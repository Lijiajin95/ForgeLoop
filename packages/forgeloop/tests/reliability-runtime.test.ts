import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ReliabilityDashboard, reliabilityReport } from '../src/runtime/reliability.js'
import type { TaskPlan } from '../src/domain/task-plan.js'
import { resolveConfig } from '../src/config.js'
import { asyncResult } from './support/runtime.js'

const PROJECT = 'forgeloop'
const NOW = new Date('2026-11-03T10:00:00.000Z')

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-reliability-runtime-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function plan(reqId: string): TaskPlan {
  return {
    taskPlanId: `plan-${reqId}`,
    requirementId: reqId,
    project: PROJECT,
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-20T00:00:00.000Z',
    tasks: [
      {
        taskId: 't1',
        goal: '目标',
        files: ['docs/a.md'],
        acceptance: '完成',
        testCommand: ['node', '-e', '0'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 2 },
        authorizationSource: '',
      },
    ],
  }
}

function verification(reqId: string, verdict: 'pass' | 'block', at: string): void {
  ensureRequirement(reqId)
  repository.recordVerification({
    requirementId: reqId,
    planVersion: 1,
    candidateSha256: `candidate-${reqId}-${at}`,
    requirementVersion: 1,
    workspaceSha256: 'workspace',
    verdict,
    reportJson: '{}',
    reportPath: 'report.json',
    reportSha256: 'sha',
    evidenceDir: 'evidence',
    sessionId: 'session',
    verifiedAt: at,
  })
}

function ensureRequirement(reqId: string): void {
  repository.db
    .prepare(
      `INSERT OR IGNORE INTO requirements (req_id, project, created_at, status, blocked_reason)
       VALUES (?, ?, '2026-10-01T00:00:00.000Z', 'in_progress', '')`,
    )
    .run(reqId, PROJECT)
}

function deployment(reqId: string, state: 'verified' | 'failed', at: string): void {
  ensureRequirement(reqId)
  repository.recordDeployment({
    reqId,
    planVersion: 1,
    candidateSha256: `candidate-${reqId}-${at}`,
    packageVersion: '0.0.2',
    targetProfile: 'web',
    artifactSha256: 'artifact',
    runtimeVersion: '0.0.2',
    state,
    checks: [
      { id: 'board', ok: state === 'verified' },
      { id: 'plugin', ok: true },
    ],
    evidenceDir: 'evidence',
    recordedBy: 'owner',
    source: 'test',
    recordedAt: at,
  })
}

function snapshot(overrides: Record<string, unknown> = {}) {
  const keyFiles = [
    'src/runtime/service.ts',
    'src/runtime/coordinator.ts',
    'src/records/repository.ts',
    'src/domain/verification.ts',
    'src/domain/admission.ts',
    'src/domain/retry-policy.ts',
  ].map((path) => ({
    path: `packages/forgeloop/${path}`,
    lines: 100,
    statements: 100,
    functions: 100,
    branches: 100,
  }))
  return {
    schemaVersion: 1,
    project: PROJECT,
    generatedAt: '2026-11-03T09:00:00.000Z',
    git: { head: 'abc123', branch: 'main', dirty: false },
    package: { name: 'forgeloop-dsh', version: '0.0.2' },
    gates: [
      {
        id: 'typecheck',
        label: '类型检查',
        status: 'pass',
        command: 'just typecheck',
        measured: 0,
        unit: 'errors',
        threshold: 0,
        durationMs: 1000,
        at: '2026-11-03T08:59:00.000Z',
      },
    ],
    tests: { files: 1, total: 1, passed: 1, failed: 0, skipped: 0, durationMs: 100 },
    coverage: {
      lines: 91,
      statements: 91,
      functions: 96,
      branches: 85,
      thresholds: { lines: 90, statements: 90, functions: 93, branches: 84 },
      files: keyFiles,
    },
    mutation: {
      score: 98,
      killed: 100,
      survived: 2,
      timeout: 0,
      noCoverage: 0,
      thresholds: { break: 80, low: 85, high: 95 },
    },
    budgets: {
      assertions: { current: 18, baseline: 18 },
      tokens: { fileLimit: 25000, overLimit: 0, maxFile: 'service.ts', maxTokens: 21000 },
    },
    suppressions: 0,
    artifacts: { coverage: 'coverage-summary.json' },
    ...overrides,
  }
}

function dashboard(options: { snapshot?: unknown; head?: string | null } = {}) {
  if (options.snapshot !== undefined) {
    const path = join(dir, 'reports', 'reliability', 'latest.json')
    mkdirSync(join(dir, 'reports', 'reliability'), { recursive: true })
    writeFileSync(path, JSON.stringify(options.snapshot), 'utf8')
  }
  return new ReliabilityDashboard({
    repository,
    project: PROJECT,
    projectPath: dir,
    now: () => NOW,
    currentHead: () => asyncResult(() => (options.head === undefined ? 'abc123' : options.head)),
  })
}

function seed(): void {
  repository.recordTaskPlan(plan('req-a'))
  repository.recordTaskRun({
    requirementId: 'req-a',
    planVersion: 1,
    taskId: 't1',
    state: 'delivered',
    reason: '',
    executedSeconds: 1,
    updatedAt: NOW.toISOString(),
  })
  verification('req-a', 'pass', '2026-10-20T00:00:00.000Z')
  verification('req-b', 'block', '2026-10-21T00:00:00.000Z')
  verification('req-b', 'pass', '2026-10-22T00:00:00.000Z')
  repository.recordBusinessReview({
    requirementId: 'req-a',
    planVersion: 1,
    candidateSha256: 'candidate-a',
    requirementVersion: 1,
    verificationSha256: 'verification',
    verdict: 'pass',
    reportJson: '{}',
    reportPath: 'report.json',
    reportSha256: 'sha',
    sessionId: 'session',
    reviewedAt: '2026-10-20T00:00:00.000Z',
  })
  deployment('req-a', 'verified', '2026-10-20T00:00:00.000Z')
  deployment('req-b', 'failed', '2026-10-21T00:00:00.000Z')
  repository.recordFailureRound('req-a', {
    roundId: 'round-1',
    stage: 'formal_test',
    summary: '测试失败',
    occurredAt: '2026-10-20T00:00:00.000Z',
  })
  repository.createOpsEvent({
    eventId: 'ops-1',
    project: PROJECT,
    resourceId: 'web',
    checkId: 'health',
    signature: 'web/health/1',
    severity: 'major',
    state: 'open',
    title: '页面不可用',
    openedAt: '2026-10-20T00:00:00.000Z',
    updatedAt: '2026-10-20T00:00:00.000Z',
  })
  repository.updateOpsEvent('ops-1', {
    state: 'recovered',
    recoveredAt: '2026-10-20T01:00:00.000Z',
    updatedAt: '2026-10-20T01:00:00.000Z',
  })
  repository.createOpsEvent({
    eventId: 'ops-2',
    project: PROJECT,
    resourceId: 'web',
    checkId: 'health',
    signature: 'web/health/2',
    severity: 'major',
    state: 'unresolved',
    title: '页面仍不可用',
    openedAt: '2026-10-22T00:00:00.000Z',
    updatedAt: '2026-10-22T00:00:00.000Z',
  })
  repository.recordCandidateBuild({
    reqId: 'req-a',
    planVersion: 1,
    candidateSha256: 'candidate-a',
    verificationSha256: 'verification',
    packageVersion: '0.0.2',
    artifactSha256: 'artifact',
    tarball: 'candidate.tgz',
    files: ['a.ts'],
    gitHead: 'abc123',
    builtAt: '2026-10-20T02:00:00.000Z',
    evidenceDir: 'evidence',
  })
}

describe('reliability dashboard', () => {
  it('combines a fresh snapshot with windowed runtime records', async () => {
    seed()
    const report = await dashboard({ snapshot: snapshot() }).report('30d')

    expect(report.snapshot.availability).toBe('fresh')
    expect(report.snapshot.keyCoverage).toMatchObject({ total: 6, passed: 6 })
    expect(report.runtime.verification).toEqual({ pass: 2, total: 3, rate: 66.7 })
    expect(report.runtime.firstPassVerification).toEqual({ pass: 1, total: 2, rate: 50 })
    expect(report.runtime.businessReview.rate).toBe(100)
    expect(report.runtime.deployment).toEqual({ pass: 1, total: 2, rate: 50 })
    expect(report.runtime.failureRounds).toMatchObject({
      total: 1,
      requirements: 1,
      perRequirement: 1,
    })
    expect(report.runtime.tasks).toMatchObject({ total: 1, delivered: 1 })
    expect(report.runtime.ops).toMatchObject({ opened: 2, closed: 2, recovered: 1, unresolved: 1 })
    expect(report.runtime.ops.mttrSeconds).toBe(3600)
    expect(report.runtime.candidateBuilds).toBe(1)
    expect(report.runtime.deploymentFailures).toEqual([{ checkId: 'board', count: 1 }])
    expect(report.runtime.trend).toHaveLength(8)
    expect(report.runtime.recentEvents.map((event) => event.kind)).toContain('verification')
    expect(report.runtime.recentEvents.map((event) => event.kind)).toContain('deployment')
    expect(report.runtime.recentEvents.map((event) => event.kind)).toContain('ops')
  })

  it('reuses the head and snapshot caches across reports', async () => {
    const instance = dashboard({ snapshot: snapshot() })
    const first = await instance.report('30d')
    const second = await instance.report('30d')
    expect(first.snapshot.availability).toBe('fresh')
    expect(second.snapshot.commit).toBe('abc123')
    expect(second.runtime.verification.total).toBe(0)
  })

  it('counts commits behind the snapshot using the real project history', async () => {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
    writeFileSync(join(dir, 'a.txt'), 'a\n')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['commit', '-qm', 'first'], { cwd: dir })
    const first = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    writeFileSync(join(dir, 'a.txt'), 'b\n')
    execFileSync('git', ['commit', '-qam', 'second'], { cwd: dir })
    const path = join(dir, 'reports', 'reliability', 'latest.json')
    mkdirSync(join(dir, 'reports', 'reliability'), { recursive: true })
    writeFileSync(
      path,
      JSON.stringify(snapshot({ git: { head: first, branch: 'main', dirty: false } })),
    )
    const instance = new ReliabilityDashboard({
      repository,
      project: PROJECT,
      projectPath: dir,
      now: () => NOW,
    })
    expect((await instance.report('30d')).snapshot.behindCommits).toBe(1)

    writeFileSync(
      path,
      JSON.stringify(snapshot({ git: { head: 'deadbeef', branch: 'main', dirty: false } })),
    )
    const unknown = new ReliabilityDashboard({
      repository,
      project: PROJECT,
      projectPath: dir,
      now: () => NOW,
    })
    expect((await unknown.report('30d')).snapshot.behindCommits).toBeNull()
  })

  it('rejects an oversized snapshot and reuses one dashboard per repository', async () => {
    const path = join(dir, 'reports', 'reliability', 'latest.json')
    mkdirSync(join(dir, 'reports', 'reliability'), { recursive: true })
    writeFileSync(path, 'x'.repeat(5 * 1024 * 1024))
    const instance = new ReliabilityDashboard({
      repository,
      project: PROJECT,
      projectPath: dir,
      now: () => NOW,
      currentHead: () => asyncResult(() => 'abc123'),
    })
    const report = await instance.report('30d')
    expect(report.snapshot.availability).toBe('invalid')
    expect(report.snapshot.error).toContain('超过')

    const config = resolveConfig({
      project: PROJECT,
      projectPath: dir,
      agent: { provider: 'fake', model: 'fake' },
      autoAdvance: false,
    })
    const first = await reliabilityReport(repository, config, () => NOW, '30d')
    const second = await reliabilityReport(repository, config, () => NOW, '30d')
    expect(first.project).toBe(PROJECT)
    expect(second.generatedAt).toBe(NOW.toISOString())
  })

  it('returns null rates when the selected window has no records', async () => {
    seed()
    const report = await dashboard({ snapshot: snapshot() }).report('7d')
    expect(report.runtime.verification.rate).toBeNull()
    expect(report.runtime.firstPassVerification.rate).toBeNull()
    expect(report.runtime.businessReview.rate).toBeNull()
    expect(report.runtime.deployment.rate).toBeNull()
    expect(report.runtime.ops).toMatchObject({ opened: 0, closed: 0, recovered: 0 })
  })

  it('reports missing, invalid and stale snapshots without failing the runtime section', async () => {
    seed()
    const missing = await dashboard().report('30d')
    expect(missing.snapshot.availability).toBe('missing')
    expect(missing.snapshot.gates).toEqual([])
    expect(missing.runtime.verification.total).toBe(3)
    expect(missing.warnings.join(' ')).toContain('未找到质量快照')

    const invalid = await dashboard({ snapshot: { schemaVersion: 99 } }).report('30d')
    expect(invalid.snapshot.availability).toBe('invalid')
    expect(invalid.snapshot.error).toContain('schemaVersion')
    expect(invalid.runtime.verification.total).toBe(3)

    const stale = await dashboard({
      snapshot: snapshot({ git: { head: 'abc123', branch: 'main', dirty: true } }),
    }).report('30d')
    expect(stale.snapshot.availability).toBe('stale')
    expect(stale.snapshot.warnings.join(' ')).toContain('未提交改动')
    expect(stale.warnings.join(' ')).toContain('均按测量点')
  })

  it('pins snapshot metrics while refreshing later verification attempts', async () => {
    seed()
    const instance = dashboard({ snapshot: snapshot() })
    const report = await instance.report('all')
    expect(report.measurement).toEqual({
      asOf: '2026-11-03T09:00:00.000Z',
      commit: 'abc123',
      branch: 'main',
      source: 'snapshot',
    })
    expect(report.window.to).toBe('2026-11-03T09:00:00.000Z')
    expect(report.runtime.verification.total).toBe(3)

    verification('req-late', 'pass', '2026-11-03T09:30:00.000Z')
    const again = await instance.report('all')
    expect(again.measurement.asOf).toBe('2026-11-03T09:00:00.000Z')
    expect(again.runtime.verification.total).toBe(3)
    expect(again.testMetrics.verification.attempts).toBe(
      report.testMetrics.verification.attempts + 1,
    )
    expect(again.revision).not.toBe(report.revision)
  })

  it('falls back to the current time and marks the measurement unbound without a snapshot', async () => {
    verification('req-a', 'pass', '2026-11-03T09:30:00.000Z')
    const report = await dashboard().report('all')
    expect(report.measurement).toEqual({
      asOf: NOW.toISOString(),
      commit: '',
      branch: '',
      source: 'current',
    })
    expect(report.runtime.verification.total).toBe(1)
    expect(report.warnings.join(' ')).toContain('未绑定测量点')
  })

  it('does not count recoveries that happened after the measurement point', async () => {
    repository.createOpsEvent({
      eventId: 'ops-late',
      project: PROJECT,
      resourceId: 'web',
      checkId: 'health',
      signature: 'late/health/1',
      severity: 'major',
      state: 'open',
      title: '测量点之后才恢复',
      openedAt: '2026-11-03T08:00:00.000Z',
      updatedAt: '2026-11-03T08:00:00.000Z',
    })
    repository.updateOpsEvent('ops-late', {
      state: 'recovered',
      recoveredAt: '2026-11-03T09:30:00.000Z',
      updatedAt: '2026-11-03T09:30:00.000Z',
    })

    const report = await dashboard({ snapshot: snapshot() }).report('all')
    expect(report.runtime.ops).toMatchObject({
      opened: 1,
      closed: 0,
      recovered: 0,
      unresolved: 1,
      mttrSeconds: null,
    })
    expect(report.runtime.recentEvents.some((event) => event.kind === 'ops')).toBe(true)
  })

  it('loads the archived M1–M4 delivery ledger and leaves it null when it is malformed', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, 'real-delivery-ledger.json')
    writeFileSync(
      path,
      JSON.stringify({
        generatedAt: '2026-12-22T20:45:00.000Z',
        source: 'audit',
        runs: [
          {
            run: '84',
            main: 'b382b165',
            startedAt: '2026-10-20T00:00:00.000Z',
            finishedAt: '2026-10-20T01:00:00.000Z',
            outcome: 'pass',
            requirements: 2,
            committed: 2,
            blocked: 0,
            candidates: 6,
            distinctCandidates: 5,
            attempts: 6,
            passedAttempts: 5,
            blockedAttempts: 1,
            firstAttemptPass: 2,
            firstCandidateSuccess: 1,
            selfUpgrade: 'complete',
            durationSeconds: 6911,
          },
        ],
      }),
    )
    const report = await dashboard({ snapshot: snapshot() }).report('30d')
    expect(report.testMetrics.deliveryArchive?.totals).toMatchObject({
      runs: 1,
      passedRuns: 1,
      requirements: 2,
      firstAttemptPass: 2,
    })
    expect(report.testMetrics.deliveryArchive?.runs[0]).toMatchObject({
      run: '84',
      main: 'b382b165',
    })

    writeFileSync(path, '{bad')
    const broken = await dashboard({ snapshot: snapshot() }).report('30d')
    expect(broken.testMetrics.deliveryArchive).toBeNull()
  })

  it('merges archived fault-injection records with the project store', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, 'fault-injection-ledger.json'),
      JSON.stringify({
        records: [
          {
            runId: 'interrupt-1',
            scenarioId: 'recovery-unknown',
            level: 'isolated-real',
            at: '2026-10-20T00:00:00.000Z',
            recoveryCorrect: true,
            autoRecovered: true,
            alert: false,
            failed: false,
          },
        ],
      }),
    )
    const archived = await dashboard({ snapshot: snapshot() }).report('30d')
    expect(archived.testMetrics.faultInjection).toMatchObject({
      records: 1,
      coveredScenarios: 1,
      recoveryCorrectRate: 100,
    })

    repository.db
      .prepare(
        `INSERT INTO fault_injection_runs (run_id, project, scenario_id, level, at)
         VALUES ('db-1', ?, 'claim-crash', 'simulated', '2026-11-02T00:00:00.000Z')`,
      )
      .run(PROJECT)
    const combined = await dashboard({ snapshot: snapshot() }).report('30d')
    expect(combined.testMetrics.faultInjection.records).toBe(2)
    expect(combined.testMetrics.faultInjection.coveredScenarios).toBe(2)
  })
})

describe('reliability metric trust', () => {
  it('changes the revision for fault records, report content and archive edits with unchanged counts', async () => {
    const instance = dashboard({ snapshot: snapshot() })
    const base = await instance.report('30d')

    repository.db
      .prepare(
        `INSERT INTO fault_injection_runs (run_id, project, scenario_id, level, at)
         VALUES ('rev-f1', ?, 'claim-crash', 'simulated', '2026-11-02T00:00:00.000Z')`,
      )
      .run(PROJECT)
    const afterFault = await instance.report('30d')
    expect(afterFault.revision).not.toBe(base.revision)

    repository.db
      .prepare('UPDATE fault_injection_runs SET detected = 1 WHERE run_id = ?')
      .run('rev-f1')
    const afterFaultUpdate = await instance.report('30d')
    expect(afterFaultUpdate.revision).not.toBe(afterFault.revision)

    verification('req-rev', 'pass', '2026-11-02T00:00:00.000Z')
    const afterVerification = await instance.report('30d')
    expect(afterVerification.revision).not.toBe(afterFaultUpdate.revision)

    repository.db
      .prepare('UPDATE requirement_verification_attempts SET report_json = ? WHERE req_id = ?')
      .run('{"changed":true}', 'req-rev')
    const afterReportChange = await instance.report('30d')
    expect(afterReportChange.revision).not.toBe(afterVerification.revision)

    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    const ledger = join(folder, 'real-delivery-ledger.json')
    writeFileSync(ledger, JSON.stringify({ runs: [] }))
    const afterLedger = await instance.report('30d')
    expect(afterLedger.revision).not.toBe(afterReportChange.revision)

    writeFileSync(ledger, JSON.stringify({ runs: [], generatedAt: '2026-12-22T00:00:00.000Z' }))
    const afterLedgerEdit = await instance.report('30d')
    expect(afterLedgerEdit.revision).not.toBe(afterLedger.revision)
  })

  it('exposes only in-window container exits and keeps them separate from delivery outcomes', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    const run = {
      run: 'forgeloop-verify-12345678-1111-2222-3333-111111111111',
      recordedAt: '2026-11-03T09:30:00.000Z',
      exitCode: 143,
      sourceSha256: null,
      evidenceSha256: 'b'.repeat(64),
    }
    const future = {
      ...run,
      run: run.run.replace('12345678', '87654321'),
      recordedAt: '2026-11-04T01:00:00.000Z',
    }
    writeFileSync(
      join(folder, 'container-runs.json'),
      JSON.stringify({ schemaVersion: 1, runs: [run, future] }),
    )
    const report = await dashboard({ snapshot: snapshot() }).report('7d')
    expect(report.testMetrics.containerRuns).toEqual([run])
    expect(report.testMetrics.deliveryArchive).toBeNull()
  })

  it('keeps new runs visible after the last quality measurement', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    const run = { run: 'new', main: 'abc', outcome: 'pass', finishedAt: '2026-11-03T09:30:00Z' }
    writeFileSync(join(folder, 'real-delivery-ledger.json'), JSON.stringify({ runs: [run] }))
    const report = await dashboard({ snapshot: snapshot() }).report('all')
    expect(report.measurement.asOf).toBe('2026-11-03T09:00:00.000Z')
    expect(report.testMetrics.deliveryArchive?.totals.runs).toBe(1)
    expect(report.testMetrics.window.to).toBe(NOW.toISOString())
  })

  it('applies the report window to fault records and delivery archive runs', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    writeFileSync(
      join(folder, 'fault-injection-ledger.json'),
      JSON.stringify({
        records: [
          {
            runId: 'old',
            scenarioId: 'claim-crash',
            level: 'simulated',
            at: '2026-09-01T00:00:00.000Z',
          },
          {
            runId: 'recent',
            scenarioId: 'claim-crash',
            level: 'simulated',
            at: '2026-10-20T00:00:00.000Z',
          },
        ],
      }),
    )
    writeFileSync(
      join(folder, 'real-delivery-ledger.json'),
      JSON.stringify({
        runs: [
          {
            run: 'old',
            main: 'a',
            startedAt: '2026-09-01T00:00:00.000Z',
            finishedAt: '2026-09-01T01:00:00.000Z',
            outcome: 'pass',
          },
          {
            run: 'recent',
            main: 'b',
            startedAt: '2026-10-20T00:00:00.000Z',
            finishedAt: '2026-10-20T01:00:00.000Z',
            outcome: 'pass',
          },
        ],
      }),
    )
    const ranged = await dashboard({ snapshot: snapshot() }).report('30d')
    expect(ranged.testMetrics.faultInjection.records).toBe(1)
    expect(ranged.testMetrics.deliveryArchive?.totals.runs).toBe(1)

    const all = await dashboard({ snapshot: snapshot() }).report('all')
    expect(all.testMetrics.faultInjection.records).toBe(2)
    expect(all.testMetrics.deliveryArchive?.totals.runs).toBe(2)
  })

  it('rejects the entire container ledger when any exit or evidence field is invalid', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(folder, { recursive: true })
    const path = join(folder, 'container-runs.json')
    const instance = dashboard({ snapshot: snapshot() })
    const run = {
      run: 'forgeloop-verify-12345678-1111-2222-3333-111111111111',
      recordedAt: '2026-11-02T09:30:00.000Z',
      exitCode: 143,
      sourceSha256: 'a'.repeat(64),
      evidenceSha256: 'b'.repeat(64),
    }
    const next = {
      ...run,
      run: run.run.replace('12345678', '87654321'),
      exitCode: 0,
      recordedAt: '2026-11-03T09:30:00.000Z',
    }
    const ledger = (runs: unknown[]) => JSON.stringify({ schemaVersion: 1, runs })
    for (const invalid of [
      '{',
      'null',
      '{"schemaVersion":9,"runs":[]}',
      '{"schemaVersion":1,"runs":{}}',
      ledger([run, null]),
      ledger([run, run]),
      ...[
        { run: 123 },
        { run: 'invalid' },
        { recordedAt: 0 },
        { recordedAt: 'bad' },
        { exitCode: '0' },
        { exitCode: 0.5 },
        { evidenceSha256: 0 },
        { evidenceSha256: 'abc' },
        { sourceSha256: false },
        { sourceSha256: 'bad' },
      ].map((fields) => ledger([run, { ...next, ...fields }])),
    ]) {
      writeFileSync(path, invalid)
      expect((await instance.report('7d')).testMetrics.containerRuns, invalid).toBeNull()
    }
    writeFileSync(path, ledger([run, next]))
    expect((await instance.report('7d')).testMetrics.containerRuns).toEqual([next, run])
  })

  it('keeps unreadable container files and invalid fault archives out of successful measurements', async () => {
    const folder = join(dir, 'reports', 'test-metrics', 'ledger')
    mkdirSync(join(folder, 'container-runs.json'), { recursive: true })
    writeFileSync(join(folder, 'fault-injection-ledger.json'), '{"records":false}')
    const instance = dashboard({ snapshot: snapshot() })
    const base = await instance.report('30d')
    expect(base.testMetrics.containerRuns).toBeNull()
    expect(base.testMetrics.faultInjection.records).toBe(0)
    repository.db
      .prepare(
        `INSERT INTO fault_injection_runs (run_id,project,scenario_id,level,at)
       VALUES ('future', ?, 'claim-crash', 'simulated', '2026-11-04T00:00:00.000Z')`,
      )
      .run(PROJECT)
    const next = await instance.report('30d')
    expect(next.revision).toBe(base.revision)
    expect(next.testMetrics.faultInjection.records).toBe(0)
  })

  it('sorts readable snapshots by time and leaves coverage and commit distance unknown if unavailable', async () => {
    const dirPath = join(dir, 'reports', 'reliability', 'history')
    mkdirSync(dirPath, { recursive: true })
    writeFileSync(join(dirPath, 'large.json'), ' '.repeat(256 * 1024) + JSON.stringify(snapshot()))
    writeFileSync(join(dirPath, 'invalid.json'), '{')
    writeFileSync(
      join(dirPath, 'a.json'),
      JSON.stringify(snapshot({ generatedAt: '2026-11-02T09:00:00.000Z' })),
    )
    writeFileSync(join(dirPath, 'b.json'), JSON.stringify(snapshot()))
    const report = await dashboard({ snapshot: snapshot({ coverage: null }), head: null }).report(
      'all',
    )
    expect(report.snapshot).toMatchObject({
      commit: 'abc123',
      keyCoverage: null,
      behindCommits: null,
    })
    expect(report.history.snapshots.map((row) => row.generatedAt)).toEqual([
      '2026-11-03T09:00:00.000Z',
      '2026-11-02T09:00:00.000Z',
    ])
  })

  it('separates failed dispatches across current and previous periods and excludes older and future work', async () => {
    for (const [id, day, source, state] of [
      ['old', '2026-10-02', 'auto-retry', 'failed'],
      ['prior', '2026-10-24', 'auto-advance', 'failed'],
      ['retried', '2026-11-01', 'auto-retry', 'failed'],
      ['finished', '2026-11-02', 'auto-advance', 'done'],
      ['future', '2026-11-04', 'auto-retry', 'failed'],
    ] as const) {
      const now = day + 'T12:00:00.000Z'
      ensureRequirement(id)
      repository.recordRequest({
        requestId: id,
        reqId: id,
        project: PROJECT,
        planVersion: 1,
        action: 'advance',
        requestedBy: 'scheduler',
        source,
        now,
      })
      repository.resolveRequest(id, state, state, now)
    }
    const { dispatch } = await dashboard({ snapshot: snapshot() }).report('7d')
    expect(dispatch).toContainEqual({ key: 'requests.total', current: 2, previous: 1 })
    expect(dispatch).toContainEqual({ key: 'requests.failed', current: 1, previous: 1 })
    expect(dispatch).toContainEqual({ key: 'requests.autoAdvance', current: 1, previous: 1 })
    expect(dispatch).toContainEqual({ key: 'requests.autoRetry', current: 1, previous: 0 })
  })

  it('counts resumed work in the corresponding dispatch period and excludes malformed failure dates', async () => {
    for (const resumedAt of [
      '2026-10-02T00:00:00.000Z',
      '2026-10-24T00:00:00.000Z',
      '2026-11-01T00:00:00.000Z',
    ]) {
      const requirementId = 'req-' + resumedAt.slice(0, 10)
      ensureRequirement(requirementId)
      repository.recordStop({
        requirementId,
        requestedBy: 'owner',
        reason: 'pause',
        requestedAt: '2026-10-01T12:00:00.000Z',
      })
      repository.resumeStop({ requirementId, resumedBy: 'owner', reason: 'resume', resumedAt })
    }
    repository.recordFailureRound('req-2026-10-02', {
      roundId: 'broken',
      stage: 'formal_test',
      summary: '测试失败',
      occurredAt: 'invalid',
    })
    const instance = dashboard({ snapshot: snapshot() })
    const week = await instance.report('7d')
    expect(week.dispatch).toContainEqual({ key: 'stops.resumed', current: 1, previous: 1 })
    expect(week.failureStages).toEqual([])
    expect((await instance.report('all')).dispatch).toContainEqual({
      key: 'stops.resumed',
      current: 3,
      previous: 0,
    })
  })

  it('only lists incidents still open at the measurement time and falls back to their IDs', async () => {
    for (const eventId of ['closed', 'open', 'future']) {
      const openedAt =
        eventId === 'future' ? '2026-11-04T00:00:00.000Z' : '2026-11-01T00:00:00.000Z'
      repository.createOpsEvent({
        eventId,
        project: PROJECT,
        resourceId: 'web',
        checkId: 'health',
        signature: 'web/' + eventId,
        severity: 'major',
        state: 'open',
        title: '',
        openedAt,
        updatedAt: openedAt,
      })
    }
    repository.updateOpsEvent('closed', {
      state: 'closed',
      closedAt: '2026-11-02T00:00:00.000Z',
      updatedAt: '2026-11-02T00:00:00.000Z',
    })
    const report = await dashboard({ snapshot: snapshot() }).report('all')
    expect(report.runtime.recentEvents).toMatchObject([{ kind: 'ops', title: '运维事件 open' }])
  })
})
