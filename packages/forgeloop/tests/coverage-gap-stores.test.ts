import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AnalysisStore } from '../src/records/analysis-store.js'
import { Database } from '../src/records/db.js'
import { DeliveryStore } from '../src/records/delivery-store.js'
import { DesignDocumentStore } from '../src/records/design-document-store.js'
import { LibraryStore } from '../src/records/library-store.js'
import { ReliabilityStore } from '../src/records/reliability-store.js'
import { SqliteRequirementQueueStore } from '../src/records/requirement-queue.js'
import { SubagentRunStore } from '../src/records/subagent-run-store.js'
import { ProgressTracker } from '../src/domain/progress.js'
import { withProgressTracking } from '../src/runtime/agent-progress.js'
import type { AgentRunResult, AgentSession, AgentTurnRequest } from '../src/runtime/agent-runner.js'
import type { LibraryEntry } from '../src/domain/library.js'
import type { AnalysisAttempt } from '../src/domain/analysis.js'
import { asyncResult } from './support/runtime.js'
import { requireValue } from './support/runtime.js'

let dir = ''
let db: Database

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-coverage-gap-'))
  db = Database.open(join(dir, 'records.sqlite'))
})

afterEach(() => {
  db.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

describe('analysis store spec records', () => {
  it('round-trips opportunities and solutions', () => {
    const store = new AnalysisStore(db)
    store.record({
      reqId: 'req-gap',
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '机会与方案',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
      opportunities: [
        {
          id: 'OPP-1',
          statement: '减少重复录入',
          kind: 'owner',
          evidence: '访谈记录',
          status: 'confirmed',
          outcome: '已纳入',
        },
      ],
      solutions: [
        {
          id: 'SOL-1',
          opportunityId: 'OPP-1',
          summary: '批量导入',
          tradeoffs: '开发成本',
          chosen: true,
          rationale: '收益最高',
        },
      ],
      createdAt: '2026-12-01T00:00:00.000Z',
    })

    const stored = store.analyses('req-gap').at(0)
    expect(stored?.opportunities).toEqual([
      {
        id: 'OPP-1',
        statement: '减少重复录入',
        kind: 'owner',
        evidence: '访谈记录',
        status: 'confirmed',
        outcome: '已纳入',
      },
    ])
    expect(stored?.solutions).toEqual([
      {
        id: 'SOL-1',
        opportunityId: 'OPP-1',
        summary: '批量导入',
        tradeoffs: '开发成本',
        chosen: true,
        rationale: '收益最高',
      },
    ])
  })

  it('round-trips the remaining specification groups', () => {
    const store = new AnalysisStore(db)
    store.record({
      reqId: 'req-groups',
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '完整规格',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
      assumptions: [
        {
          id: 'AS-1',
          statement: '用户愿意接受两步入场',
          basis: 'inference',
          source: '访谈',
          impact: '影响入场流程',
          needsConfirmation: true,
          category: 'usability',
          testMethod: '可用性访谈',
          successThreshold: '八成用户一次完成',
        },
      ],
      conflicts: [
        {
          existingReqId: 'req-old',
          commitment: '旧版保留入口',
          conflict: '新版要合并入口',
          options: ['保留旧入口', '合并入口'],
          decisionNeeded: '由所有者决定入口数量',
        },
      ],
      references: [
        {
          id: 'REF-1',
          kind: 'project_doc',
          locator: 'docs/product/product.md',
          version: 'v1',
          excerpt: '入口约定',
          pointIds: [],
          acceptanceIds: [],
        },
      ],
      uiMap: [
        {
          id: 'UI-1',
          entry: '工作台',
          path: '/board',
          feedback: '提示保存成功',
          states: ['默认'],
          pointIds: [],
          acceptanceIds: [],
          prototypeRef: 'docs/design.md',
          prototypeVersion: 'v1',
        },
      ],
      samples: [
        {
          id: 'SMP-1',
          kind: 'normal',
          acceptanceIds: [],
          data: '样例数据',
          precondition: '已登录',
          steps: ['打开工作台'],
          expected: '展示列表',
          observeAt: '打开后',
        },
      ],
      quality: [
        {
          id: 'QA-1',
          kind: 'performance',
          metric: '首屏耗时',
          target: '小于一秒',
          measure: '计时',
          pointIds: [],
          acceptanceIds: [],
        },
      ],
      data: [
        {
          id: 'DATA-1',
          entity: '订单',
          fields: [{ name: 'id', type: 'string', constraints: '唯一' }],
          retention: '一年后归档',
          pii: true,
          pointIds: [],
          acceptanceIds: [],
        },
      ],
      createdAt: '2026-12-01T00:00:00.000Z',
    })

    const [stored] = store.analyses('req-groups')
    const analysis = requireValue(stored)
    expect(analysis.assumptions).toEqual([
      {
        id: 'AS-1',
        statement: '用户愿意接受两步入场',
        basis: 'inference',
        source: '访谈',
        impact: '影响入场流程',
        needsConfirmation: true,
        category: 'usability',
        testMethod: '可用性访谈',
        successThreshold: '八成用户一次完成',
      },
    ])
    expect(analysis.conflicts).toEqual([
      {
        existingReqId: 'req-old',
        commitment: '旧版保留入口',
        conflict: '新版要合并入口',
        options: ['保留旧入口', '合并入口'],
        decisionNeeded: '由所有者决定入口数量',
      },
    ])
    expect(analysis.references?.[0]?.locator).toBe('docs/product/product.md')
    expect(analysis.uiMap?.[0]?.path).toBe('/board')
    expect(analysis.samples?.[0]?.steps).toEqual(['打开工作台'])
    expect(analysis.quality?.[0]?.target).toBe('小于一秒')
    expect(analysis.data?.[0]).toMatchObject({
      entity: '订单',
      retention: '一年后归档',
      pii: true,
    })
  })
})

describe('analysis store spec records', () => {
  it('keeps one invalidation per target requirement version', () => {
    const store = new AnalysisStore(db)
    store.recordInvalidation({
      reqId: 'req-inv',
      analysisVersion: 1,
      fromRequirementVersion: 1,
      toRequirementVersion: 2,
      reason: '初版',
      createdAt: '2026-12-01T00:00:00.000Z',
    })
    store.recordInvalidation({
      reqId: 'req-inv',
      analysisVersion: 1,
      fromRequirementVersion: 1,
      toRequirementVersion: 2,
      reason: '修订',
      createdAt: '2026-12-02T00:00:00.000Z',
    })
    store.recordInvalidation({
      reqId: 'req-inv',
      analysisVersion: 1,
      fromRequirementVersion: 1,
      toRequirementVersion: 3,
      reason: '再修订',
      createdAt: '2026-12-03T00:00:00.000Z',
    })

    expect(
      store.invalidations('req-inv').map((row) => [row.toRequirementVersion, row.reason]),
    ).toEqual([
      [2, '修订'],
      [3, '再修订'],
    ])
  })

  it('records attempts with failure kinds and reads the latest library review', () => {
    const store = new AnalysisStore(db)
    const attempt: AnalysisAttempt = {
      reqId: 'req-att',
      requirementVersion: 1,
      attempt: 1,
      kind: 'initial',
      outcome: 'failed',
      detail: '首次失败',
      model: 'm',
      promptVersion: 'p',
      transcriptPath: '/tmp/t',
      toolCalls: ['tool'],
      createdAt: '2026-12-01T00:00:00.000Z',
    }
    store.recordAttempt({
      ...attempt,
      failureKind: 'structural',
      failureCode: 'E1',
      childSessionId: 'child-1',
      libraryReview: 'review-1',
    })
    store.recordAttempt({
      ...attempt,
      attempt: 2,
      kind: 'auto',
      outcome: 'done',
      createdAt: '2026-12-02T00:00:00.000Z',
    })
    store.recordAttempt({
      ...attempt,
      requirementVersion: 2,
      failureKind: 'transient',
    })

    expect(
      store
        .attempts('req-att')
        .map((row) => [
          row.requirementVersion,
          row.attempt,
          row.outcome,
          row.failureKind,
          row.childSessionId,
        ]),
    ).toEqual([
      [1, 1, 'failed', 'structural', 'child-1'],
      [1, 2, 'done', '', undefined],
      [2, 1, 'failed', 'transient', undefined],
    ])
    expect(store.attempts('req-att', 2)).toHaveLength(1)
    expect(store.latestReview('req-att')).toBe('review-1')
    expect(store.latestReview('missing')).toBe('')
  })

  it('treats blank stored list columns as empty lists', () => {
    const store = new AnalysisStore(db)
    store.record({
      reqId: 'req-blank',
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '空列',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
      createdAt: '2026-12-01T00:00:00.000Z',
    })
    db.prepare("UPDATE requirement_analyses SET scenarios = '' WHERE req_id = 'req-blank'").run()
    expect(store.analyses('req-blank')[0]?.scenarios).toEqual([])
  })

  it('treats a non-object stored spec payload as an empty specification', () => {
    const store = new AnalysisStore(db)
    store.record({
      reqId: 'req-null-spec',
      analysisVersion: 1,
      requirementVersion: 1,
      goal: '空规格',
      scenarios: [],
      acceptanceCriteria: [],
      clarifications: [],
      scope: ['范围'],
      createdAt: '2026-12-01T00:00:00.000Z',
    })
    db.prepare(
      "UPDATE requirement_analysis_specs SET spec_json = 'null' WHERE req_id = 'req-null-spec'",
    ).run()

    const stored = store.analyses('req-null-spec').at(0)
    expect(stored?.goal).toBe('空规格')
    expect(stored?.scope).toEqual([])
    expect(stored?.businessPoints).toEqual([])
    expect(stored?.opportunities).toEqual([])
  })
})

describe('delivery store handoffs', () => {
  it('updates a handoff in place and degrades an unknown state to build_failed', () => {
    const store = new DeliveryStore(db)
    expect(store.handoff('req-d', 'sha-1', 'target-1')).toBeNull()

    store.recordHandoff({
      reqId: 'req-d',
      candidateSha256: 'sha-1',
      targetId: 'target-1',
      state: 'built',
      detail: '构建完成',
      updatedAt: '2026-12-01T00:00:00.000Z',
    })
    expect(store.handoff('req-d', 'sha-1', 'target-1')).toMatchObject({
      state: 'built',
      detail: '构建完成',
    })

    store.recordHandoff({
      reqId: 'req-d',
      candidateSha256: 'sha-1',
      targetId: 'target-1',
      state: 'deployed',
      detail: '已部署',
      updatedAt: '2026-12-01T01:00:00.000Z',
    })
    expect(store.handoff('req-d', 'sha-1', 'target-1')).toMatchObject({
      state: 'deployed',
      detail: '已部署',
    })

    db.prepare("UPDATE delivery_handoffs SET state = 'unknown-state' WHERE req_id = 'req-d'").run()
    expect(store.handoff('req-d', 'sha-1', 'target-1')?.state).toBe('build_failed')
  })

  it('tracks rechecks idempotently and truncates long outcome details', () => {
    const store = new DeliveryStore(db)
    store.ensureRechecks({
      reqId: 'req-d',
      intentId: 'intent-1',
      eventIds: ['event-1', 'event-2'],
      at: '2026-12-01T00:00:00.000Z',
    })
    store.ensureRechecks({
      reqId: 'req-d',
      intentId: 'intent-1',
      eventIds: ['event-1'],
      at: '2026-12-01T01:00:00.000Z',
    })
    expect(store.pendingRechecks('req-d').map((row) => row.eventId)).toEqual(['event-1', 'event-2'])
    expect(store.allPendingRechecks()).toHaveLength(2)

    store.recordRecheckOutcome({
      reqId: 'req-d',
      intentId: 'intent-1',
      eventId: 'event-1',
      state: 'done',
      detail: '完成',
      at: '2026-12-01T02:00:00.000Z',
    })
    expect(store.pendingRechecks('req-d').map((row) => row.eventId)).toEqual(['event-2'])
    expect(store.allPendingRechecks()).toHaveLength(1)

    store.recordRecheckOutcome({
      reqId: 'req-d',
      intentId: 'intent-1',
      eventId: 'event-2',
      state: 'pending',
      detail: 'x'.repeat(1500),
      at: '2026-12-01T03:00:00.000Z',
    })
    expect(store.pendingRechecks('req-d')[0]?.detail).toHaveLength(1000)
  })
})

describe('design document store lookups', () => {
  it('records versions and resolves the latest document by path', () => {
    const store = new DesignDocumentStore(db)
    expect(store.documentsOf('req-doc')).toEqual([])

    store.record({
      reqId: 'req-doc',
      requirementVersion: 1,
      project: 'proj',
      kind: 'inline',
      path: '',
      sha256: 'sha-inline',
      bytes: 5,
      title: '内联文档',
      submittedBy: 'owner',
      source: 'test',
      capturedAt: '2026-12-01T00:00:00.000Z',
    })
    store.record({
      reqId: 'req-doc',
      requirementVersion: 2,
      project: 'proj',
      kind: 'project-doc',
      path: 'docs/design.md',
      sha256: 'sha-v2',
      bytes: 9,
      title: '设计文档',
      submittedBy: 'owner',
      source: 'test',
      capturedAt: '2026-12-01T01:00:00.000Z',
    })
    store.record({
      reqId: 'req-doc',
      requirementVersion: 2,
      project: 'proj',
      kind: 'inline',
      path: '',
      sha256: 'sha-ignored',
      bytes: 1,
      title: '重复版本',
      submittedBy: 'owner',
      source: 'test',
      capturedAt: '2026-12-01T02:00:00.000Z',
    })
    store.record({
      reqId: 'req-other',
      requirementVersion: 1,
      project: 'proj',
      kind: 'project-doc',
      path: 'docs/design.md',
      sha256: 'sha-newest',
      bytes: 7,
      title: '更新的设计文档',
      submittedBy: 'owner',
      source: 'test',
      capturedAt: '2026-12-02T00:00:00.000Z',
    })

    expect(store.documentsOf('req-doc').map((row) => row.kind)).toEqual(['inline', 'project-doc'])
    expect(store.documentsOf('req-doc')[1]?.sha256).toBe('sha-v2')
    expect(store.latestByPath('proj', ' docs/design.md ')).toMatchObject({
      reqId: 'req-other',
      sha256: 'sha-newest',
    })
    expect(store.latestByPath('proj', '   ')).toBeNull()
    expect(store.latestByPath('proj', 'docs/missing.md')).toBeNull()
  })
})

describe('library store decoding', () => {
  function entry(overrides: Partial<LibraryEntry> = {}): LibraryEntry {
    return {
      id: 'a',
      title: 'A',
      status: 'confirmed',
      topics: ['topic-a'],
      summary: '摘要',
      path: 'docs/product/library/a.md',
      ref: '',
      always: false,
      source: 'docs/product/product.md',
      provenanceKind: 'user',
      updatedAt: '2026-12-01',
      body: '正文',
      ...overrides,
    }
  }

  it('syncs entries and marks removed ones missing', () => {
    const store = new LibraryStore(db)
    store.sync(
      [
        { entry: entry({ id: 'a', always: true }), sha256: 'sha-a', bytes: 10 },
        { entry: entry({ id: 'b', status: 'draft' }), sha256: 'sha-b', bytes: 20 },
      ],
      '2026-12-01T00:00:00.000Z',
    )
    expect(store.list().map((row) => row.id)).toEqual(['a', 'b'])
    expect(store.byId('a')).toMatchObject({ always: true, missing: false })
    expect(store.byId('b')).toMatchObject({ status: 'draft', always: false, missing: false })
    expect(store.byId('missing')).toBeNull()

    store.sync(
      [{ entry: entry({ id: 'a' }), sha256: 'sha-a', bytes: 10 }],
      '2026-12-02T00:00:00.000Z',
    )
    expect(store.byId('b')?.missing).toBe(true)
  })

  it('fails closed on corrupted status and topic columns', () => {
    const store = new LibraryStore(db)
    store.sync([{ entry: entry(), sha256: 'sha-a', bytes: 10 }], '2026-12-01T00:00:00.000Z')

    db.prepare("UPDATE library_entries SET status = 'active' WHERE id = 'a'").run()
    expect(() => store.byId('a')).toThrow('status 取值非法')

    db.prepare(
      "UPDATE library_entries SET status = 'confirmed', topics_json = 'x' WHERE id = 'a'",
    ).run()
    expect(() => store.byId('a')).toThrow('不是合法 JSON')

    db.prepare("UPDATE library_entries SET topics_json = '{\"topic\":true}' WHERE id = 'a'").run()
    expect(() => store.byId('a')).toThrow('不是字符串数组')

    db.prepare("UPDATE library_entries SET topics_json = '[\"topic-a\",1]' WHERE id = 'a'").run()
    expect(() => store.byId('a')).toThrow('不是字符串数组')
  })
})

describe('reliability store projections', () => {
  function seed(): ReliabilityStore {
    db.prepare(
      `INSERT INTO requirements (req_id, project, created_at, status, blocked_reason)
       VALUES ('req-rel', 'proj', '2026-12-01T00:00:00.000Z', 'delivered', '')`,
    ).run()

    const insertAttempt = db.prepare(
      `INSERT INTO requirement_verification_attempts
         (attempt_id, req_id, plan_version, candidate_sha256, attempt_number, requirement_version,
          verdict, report_json, report_path, report_sha256, evidence_dir, verified_at)
       VALUES (?, 'req-rel', 1, ?, ?, 1, ?, ?, '/tmp/report', 'report-sha', '/tmp/evidence', ?)`,
    )
    insertAttempt.run('attempt-null', 'sha-1', 1, 'pass', 'null', '2026-12-01T00:00:00.000Z')
    insertAttempt.run(
      'attempt-items',
      'sha-2',
      2,
      'block',
      JSON.stringify({ scenarios: [null, { status: 'pass', commands: ['a'] }, { commands: 'x' }] }),
      '2026-12-02T00:00:00.000Z',
    )
    insertAttempt.run(
      'attempt-broken',
      'sha-3',
      3,
      'block',
      '{not-json',
      '2026-12-03T00:00:00.000Z',
    )

    const insertDeployment = db.prepare(
      `INSERT INTO requirement_deployments
         (req_id, plan_version, candidate_sha256, package_version, target_profile, artifact_sha256,
          runtime_version, state, checks_json, evidence_dir, recorded_at)
       VALUES ('req-rel', 1, ?, '0.0.1', ?, 'artifact', '26.0.0', ?, ?, '/tmp/evidence', ?)`,
    )
    insertDeployment.run(
      'sha-1',
      'default',
      'verified',
      '{"check":true}',
      '2026-12-01T00:00:00.000Z',
    )
    insertDeployment.run(
      'sha-2',
      'default',
      'failed',
      JSON.stringify([{ ok: false, id: 'check-1' }]),
      '2026-12-02T00:00:00.000Z',
    )
    insertDeployment.run('sha-3', 'alternate', 'failed', 'not-json', '2026-12-03T00:00:00.000Z')

    const insertReview = db.prepare(
      `INSERT INTO requirement_business_reviews
         (req_id, plan_version, candidate_sha256, requirement_version, verification_sha256,
          verdict, report_json, report_path, report_sha256, reviewed_at)
       VALUES ('req-rel', 1, ?, 1, 'verification-sha', ?, '{}', '/tmp/report', 'report-sha', ?)`,
    )
    insertReview.run('sha-1', 'pass', '2026-12-01T00:00:00.000Z')
    insertReview.run('sha-2', 'block', '2026-12-02T00:00:00.000Z')

    const insertVerification = db.prepare(
      `INSERT INTO requirement_verifications
         (req_id, plan_version, candidate_sha256, requirement_version, workspace_sha256,
          verdict, report_json, report_path, report_sha256, evidence_dir, verified_at)
       VALUES ('req-rel', 1, ?, 1, '', ?, '{}', '/tmp/report', 'report-sha',
               '/tmp/evidence', ?)`,
    )
    insertVerification.run('sha-1', 'pass', '2026-12-01T00:00:00.000Z')
    insertVerification.run('sha-2', 'block', '2026-12-02T00:00:00.000Z')

    db.prepare(
      `INSERT INTO requirement_admissions
         (admission_id, req_id, requirement_version, decision, code, reason, basis_json,
          policy_version, decided_by, created_at)
       VALUES ('adm-1', 'req-rel', 1, 'admit', 'ok', '', '{}', 'v1', 'system',
               '2026-12-01T00:00:00.000Z')`,
    ).run()

    return new ReliabilityStore(db)
  }

  it('projects verification scenarios and degrades broken reports', () => {
    const store = seed()
    expect(store.reliabilityReviewFacts('proj')).toMatchObject([
      { candidateSha256: 'sha-1', verdict: 'pass' },
      { candidateSha256: 'sha-2', verdict: 'block' },
    ])
    expect(store.reliabilityReviewFacts('other')).toEqual([])
    const reports = store.scenarioReports('proj')
    expect(reports.map((report) => report.at)).toEqual([
      '2026-12-01T00:00:00.000Z',
      '2026-12-02T00:00:00.000Z',
    ])
    expect(reports[0]?.scenarios).toEqual([])
    expect(reports[1]?.scenarios).toEqual([
      { status: 'pass', commands: 1 },
      { status: 'unknown', commands: 0 },
    ])
  })

  it('projects development metric facts including admissions', () => {
    const store = seed()
    const facts = store.devMetricFacts('proj')
    expect(facts.admissions).toEqual([
      { reqId: 'req-rel', requirementVersion: 1, at: '2026-12-01T00:00:00.000Z' },
    ])
    expect(facts.attempts.map((attempt) => attempt.verdict)).toEqual(['pass', 'block', 'block'])
    expect(facts.requirements).toEqual([
      {
        reqId: 'req-rel',
        status: 'delivered',
        blockedReason: '',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ])
  })

  it('keeps passing and blocking verdicts apart in reliability facts', () => {
    const store = seed()
    expect(store.reliabilityVerifications('proj').map((fact) => fact.verdict)).toEqual([
      'pass',
      'block',
      'block',
    ])
    expect(store.reliabilityBusinessReviews('proj').map((fact) => fact.verdict)).toEqual([
      'pass',
      'block',
    ])
  })

  it('parses deployment checks from arrays and tolerates broken payloads', () => {
    const store = seed()
    const checks = store.reliabilityDeployments('proj').map((fact) => fact.checks)
    expect(checks).toEqual([[], [{ ok: false, id: 'check-1' }], []])
  })

  it('stores and reads reliability samples while skipping corrupt payloads', () => {
    const store = new ReliabilityStore(db)
    const payload = {
      asOf: '2026-12-01T00:00:00.000Z',
      commit: 'abc',
      verification: { pass: 1, total: 2, rate: 50 },
      firstPassVerification: { pass: 1, total: 2, rate: 50 },
      businessReview: { pass: 1, total: 2, rate: 50 },
      deployment: { pass: 1, total: 2, rate: 50 },
      failureRounds: { total: 1, requirements: 1 },
      tasks: { total: 1, delivered: 1, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
      ops: { opened: 1, closed: 1, recovered: 1, unresolved: 0, mttrSeconds: 60 },
      candidateBuilds: 1,
      deploymentIntents: { verified: 1, failed: 0, rolledBack: 0, pending: 0 },
    }
    db.prepare(
      `INSERT INTO reliability_metric_samples (project, sampled_at, revision, payload_json)
       VALUES ('proj', '2026-12-01T00:00:00.000Z', 'rev-broken', 'not-json')`,
    ).run()
    db.prepare(
      `INSERT INTO reliability_metric_samples (project, sampled_at, revision, payload_json)
       VALUES ('proj', '2026-12-02T00:00:00.000Z', 'rev-empty', '{}')`,
    ).run()

    expect(
      store.recordReliabilitySample({
        project: 'proj',
        sampledAt: '2026-12-03T00:00:00.000Z',
        revision: 'rev-1',
        payload,
      }),
    ).toBe(3)
    expect(
      store.recordReliabilitySample({
        project: 'proj',
        sampledAt: '2026-12-04T00:00:00.000Z',
        revision: 'rev-2',
        payload,
      }),
    ).toBe(4)

    expect(store.reliabilitySamples('proj').map((sample) => sample.sampleId)).toEqual([4, 3])
    expect(store.reliabilitySamples('proj', 1)).toHaveLength(1)
    expect(store.latestReliabilitySample('proj')?.revision).toBe('rev-2')
    expect(store.latestReliabilitySample('missing')).toBeNull()
  })
})

describe('sqlite requirement queue store', () => {
  it('appends, claims and removes queue entries', () => {
    const store = new SqliteRequirementQueueStore(db)
    expect(store.list()).toEqual([])
    expect(store.find('req-a')).toBeNull()
    expect(store.claimNext('2026-12-01T00:00:00.000Z')).toBeNull()

    expect(
      store.append({
        requirementId: 'req-a',
        project: 'proj',
        enqueuedAt: '2026-12-01T00:00:00.000Z',
      }),
    ).toEqual({
      requirementId: 'req-a',
      project: 'proj',
      enqueuedAt: '2026-12-01T00:00:00.000Z',
      sequence: 1,
      state: 'queued',
      claimedAt: '',
    })
    expect(
      store.append({
        requirementId: 'req-b',
        project: 'proj',
        enqueuedAt: '2026-12-01T01:00:00.000Z',
      }).sequence,
    ).toBe(2)
    expect(store.list().map((row) => row.requirementId)).toEqual(['req-a', 'req-b'])

    expect(store.claimNext('2026-12-01T02:00:00.000Z')).toMatchObject({
      requirementId: 'req-a',
      state: 'claimed',
      claimedAt: '2026-12-01T02:00:00.000Z',
    })
    expect(store.find('req-a')?.state).toBe('claimed')
    expect(store.claimNext('2026-12-01T03:00:00.000Z')).toBeNull()

    expect(store.remove('req-a')).toBe(true)
    expect(store.remove('req-a')).toBe(false)
    expect(store.claimNext('2026-12-01T04:00:00.000Z')?.requirementId).toBe('req-b')
  })

  it('decodes non-text columns as empty values instead of failing', () => {
    const store = new SqliteRequirementQueueStore(db)
    db.prepare(
      `INSERT INTO requirement_queue (req_id, project, enqueued_at, sequence, state, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      'req-blob',
      'proj',
      '2026-12-01T00:00:00.000Z',
      9,
      new Uint8Array([1, 2, 3]),
      new Uint8Array([4, 5, 6]),
    )
    expect(store.find('req-blob')).toEqual({
      requirementId: 'req-blob',
      project: 'proj',
      enqueuedAt: '2026-12-01T00:00:00.000Z',
      sequence: 9,
      state: 'queued',
      claimedAt: '',
    })
  })
})

describe('subagent run store phases', () => {
  it('keeps review runs separate from analysis runs', () => {
    const store = new SubagentRunStore(db)
    store.start({
      runId: 'run-analysis',
      reqId: 'req-sub',
      requirementVersion: 1,
      phase: 'analysis',
      attempt: 1,
      parentSessionId: 'parent-1',
      provider: 'provider',
      model: 'model',
      startedAt: '2026-12-01T00:00:00.000Z',
    })
    store.start({
      runId: 'run-review',
      reqId: 'req-sub',
      requirementVersion: 1,
      phase: 'review',
      attempt: 1,
      parentSessionId: 'parent-1',
      provider: 'provider',
      model: 'model',
      startedAt: '2026-12-01T01:00:00.000Z',
    })

    expect(store.running('req-sub', 1, 'analysis').map((run) => run.runId)).toEqual([
      'run-analysis',
    ])
    expect(store.running('req-sub', 1, 'review').map((run) => run.runId)).toEqual(['run-review'])

    store.finish('run-review', 'completed', '通过', '2026-12-01T02:00:00.000Z')
    expect(store.list('req-sub').map((run) => [run.runId, run.phase, run.status])).toEqual([
      ['run-analysis', 'analysis', 'running'],
      ['run-review', 'review', 'completed'],
    ])
  })
})

describe('progress tracking wrapper', () => {
  function completed(turn: AgentTurnRequest): AgentRunResult {
    return {
      status: 'completed',
      text: 'ok',
      sessionId: 's1',
      reason: '',
      transcriptPath: turn.transcriptPath,
      durationMs: 1,
      toolCalls: [],
    }
  }

  it('returns the original session when no requirement is bound', () => {
    const base: AgentSession = {
      sessionId: 's1',
      send(turn) {
        return asyncResult(() => {
          return completed(turn)
        })
      },
      close() {
        return asyncResult(() => {})
      },
    }
    expect(withProgressTracking(base, undefined, new ProgressTracker())).toBe(base)
    expect(withProgressTracking(base, '', new ProgressTracker())).toBe(base)
  })

  it('records activity while forwarding identity, readiness and close', async () => {
    const tracker = new ProgressTracker()
    const seen: AgentTurnRequest[] = []
    const ensureReady = vi.fn(() => asyncResult(() => undefined))
    const close = vi.fn(() => asyncResult(() => undefined))
    const base: AgentSession = {
      sessionId: 's1',
      parentSessionId: 'parent-1',
      ensureReady,
      send(turn) {
        return asyncResult(() => {
          seen.push(turn)
          turn.onActivity?.([{ type: 'tool' }])
          return completed(turn)
        })
      },
      close,
    }

    const wrapped = withProgressTracking(base, 'req-1', tracker)
    expect(wrapped.sessionId).toBe('s1')
    expect(wrapped.parentSessionId).toBe('parent-1')
    await wrapped.ensureReady?.()
    expect(ensureReady).toHaveBeenCalledTimes(1)

    const onActivity = vi.fn()
    await wrapped.send({ prompt: 'p', transcriptPath: '/tmp/t', onActivity })
    expect(onActivity).toHaveBeenCalledWith([{ type: 'tool' }])
    expect(tracker.last('req-1')).toBeGreaterThan(0)

    await wrapped.close()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('omits optional members and keeps recording when callers pass no activity handler', async () => {
    const tracker = new ProgressTracker()
    const seen: AgentTurnRequest[] = []
    const wrapped = withProgressTracking(
      {
        sessionId: 's2',
        send(turn) {
          return asyncResult(() => {
            seen.push(turn)
            return completed(turn)
          })
        },
        close() {
          return asyncResult(() => {})
        },
      },
      'req-2',
      tracker,
    )

    expect(wrapped.parentSessionId).toBeUndefined()
    expect(typeof wrapped.ensureReady).toBe('undefined')
    await wrapped.send({ prompt: 'p', transcriptPath: '/tmp/t' })
    seen[0]?.onActivity?.([{ type: 'text' }])
    expect(tracker.last('req-2')).toBeGreaterThan(0)
  })

  it('keeps readiness safe when the wrapped hook disappears after wrapping', async () => {
    const tracker = new ProgressTracker()
    const session: AgentSession = {
      sessionId: 's3',
      ensureReady: () => asyncResult(() => undefined),
      send(turn) {
        return asyncResult(() => {
          return completed(turn)
        })
      },
      close() {
        return asyncResult(() => {})
      },
    }
    const wrapped = withProgressTracking(session, 'req-3', tracker)

    await wrapped.ensureReady?.()
    delete session.ensureReady
    await expect(wrapped.ensureReady?.()).resolves.toBeUndefined()
    expect(wrapped.parentSessionId).toBeUndefined()
  })
})
