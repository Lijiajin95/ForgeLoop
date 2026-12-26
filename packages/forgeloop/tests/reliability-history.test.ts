import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  parseReliabilitySample,
  parseReliabilitySnapshot,
  snapshotHistoryPoint,
  type ReliabilitySamplePayload,
} from '../src/domain/reliability.js'
import { resolveConfig } from '../src/config.js'
import * as workspace from '../src/runtime/workspace.js'
import { ReliabilityDashboard, reliabilityReport } from '../src/runtime/reliability.js'
import { asyncResult } from './support/runtime.js'

const PROJECT = 'forgeloop'
const NOW = new Date('2026-11-03T10:00:00.000Z')

let dir = ''
let repository: Repository

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-reliability-history-'))
  repository = new Repository(Database.open(join(dir, 'records.sqlite')))
})

afterEach(() => {
  repository.close()
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function payload(overrides: Partial<ReliabilitySamplePayload> = {}): ReliabilitySamplePayload {
  return {
    asOf: '2026-11-03T09:00:00.000Z',
    commit: 'abc123',
    verification: { pass: 1, total: 2, rate: 50 },
    firstPassVerification: { pass: 1, total: 1, rate: 100 },
    businessReview: { pass: 1, total: 1, rate: 100 },
    deployment: { pass: 1, total: 1, rate: 100 },
    failureRounds: { total: 2, requirements: 1 },
    tasks: { total: 1, delivered: 1, failed: 0, blocked: 0, awaitingUser: 0, running: 0 },
    ops: { opened: 1, closed: 1, recovered: 1, unresolved: 0, mttrSeconds: 3600 },
    candidateBuilds: 1,
    deploymentIntents: { verified: 1, failed: 0, rolledBack: 0, pending: 0 },
    ...overrides,
  }
}

function snapshotJson(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    project: PROJECT,
    generatedAt: '2026-11-02T09:00:00.000Z',
    git: { head: 'aaa111', branch: 'main', dirty: false },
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
        at: '2026-11-02T08:59:00.000Z',
      },
      {
        id: 'mutation',
        label: '变异测试',
        status: 'not_run',
        command: 'just mutation',
        measured: null,
        unit: '% score',
        threshold: 80,
        durationMs: null,
        at: '',
      },
    ],
    tests: { files: 1, total: 2, passed: 2, failed: 0, skipped: 0, durationMs: 100 },
    coverage: {
      lines: 91,
      statements: 91,
      functions: 96,
      branches: 85,
      thresholds: { lines: 90, statements: 90, functions: 93, branches: 84 },
      files: [],
    },
    mutation: {
      score: null,
      killed: 0,
      survived: 0,
      timeout: 0,
      noCoverage: 0,
      thresholds: { break: 80, low: 85, high: 95 },
    },
    budgets: {
      assertions: { current: 18, baseline: 18 },
      tokens: { fileLimit: 25000, overLimit: 0, maxFile: 'service.ts', maxTokens: 21000 },
    },
    suppressions: 0,
    artifacts: {},
    ...overrides,
  }
}

function writeHistory(name: string, value: unknown): void {
  const history = join(dir, 'reports', 'reliability', 'history')
  mkdirSync(history, { recursive: true })
  writeFileSync(
    join(history, name),
    typeof value === 'string' ? value : JSON.stringify(value),
    'utf8',
  )
}

function writeLatest(value: unknown): void {
  const latest = join(dir, 'reports', 'reliability', 'latest.json')
  mkdirSync(join(dir, 'reports', 'reliability'), { recursive: true })
  writeFileSync(latest, JSON.stringify(value), 'utf8')
}

function first<T>(items: readonly T[]): T {
  const item = items[0]
  if (item === undefined) throw new Error('缺少可靠性记录')
  return item
}

function verification(reqId: string, verdict: 'pass' | 'block', at: string): void {
  repository.db
    .prepare(
      `INSERT OR IGNORE INTO requirements (req_id, project, created_at, status, blocked_reason)
       VALUES (?, ?, '2026-10-01T00:00:00.000Z', 'in_progress', '')`,
    )
    .run(reqId, PROJECT)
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

function dashboard(
  now: () => Date,
  options: {
    sampleLimit?: number
    snapshotHistoryLimit?: number
    sampleHeartbeatMs?: number
  } = {},
) {
  return new ReliabilityDashboard({
    repository,
    project: PROJECT,
    projectPath: dir,
    now,
    currentHead: () => asyncResult(() => 'abc123'),
    ...options,
  })
}

describe('reliability metric samples', () => {
  it('round-trips every recorded rate and count', () => {
    const parsed = parseReliabilitySample(JSON.parse(JSON.stringify(payload())))
    expect(parsed).toEqual(payload())
  })

  it('rejects malformed payloads instead of inventing zero values', () => {
    expect(() => parseReliabilitySample({})).toThrow()
    expect(() =>
      parseReliabilitySample({ ...payload(), verification: { pass: 2, total: 1 } }),
    ).toThrow()
    expect(() => parseReliabilitySample({ ...payload(), ops: { opened: 'x' } })).toThrow()
  })

  it('summarizes a quality snapshot into a compact history point', () => {
    const point = snapshotHistoryPoint(parseReliabilitySnapshot(snapshotJson()))
    expect(point.gates).toEqual({ pass: 1, fail: 0, skipped: 0, notRun: 1 })
    expect(point.tests).toMatchObject({ passed: 2, total: 2, failed: 0, skipped: 0 })
    expect(point.coverage).toEqual({ lines: 91, statements: 91, functions: 96, branches: 85 })
    expect(point.mutation).toEqual({ score: null })
    expect(point.commit).toBe('aaa111')
  })

  it('keeps snapshot history usable when optional sections are missing', () => {
    const point = snapshotHistoryPoint(
      parseReliabilitySnapshot(
        snapshotJson({
          gates: [
            {
              id: 'lint',
              label: 'ESLint',
              status: 'fail',
              command: 'just lint',
              measured: 2,
              unit: 'errors',
              threshold: 0,
              durationMs: 1000,
              at: '',
            },
            {
              id: 'format',
              label: '格式',
              status: 'skipped',
              command: 'just format',
              measured: null,
              unit: 'files',
              threshold: 0,
              durationMs: null,
              at: '',
            },
          ],
          tests: null,
          coverage: null,
          mutation: null,
          artifacts: undefined,
        }),
      ),
    )
    expect(point.gates).toEqual({ pass: 0, fail: 1, skipped: 1, notRun: 0 })
    expect(point.tests).toBeNull()
    expect(point.coverage).toBeNull()
    expect(point.mutation).toBeNull()
  })

  it('keeps zero-sample rates explicit instead of coercing them', () => {
    const parsed = parseReliabilitySample(
      payload({
        verification: { pass: 0, total: 0, rate: null },
        ops: { opened: 0, closed: 0, recovered: 0, unresolved: 0, mttrSeconds: null },
      }),
    )
    expect(parsed.verification).toEqual({ pass: 0, total: 0, rate: null })
    expect(parsed.ops.mttrSeconds).toBeNull()
  })

  it('rejects non-integer sample counts', () => {
    expect(() => parseReliabilitySample({ ...payload(), candidateBuilds: 1.5 })).toThrow()
    expect(() => parseReliabilitySample({ ...payload(), candidateBuilds: -1 })).toThrow()
  })
})

describe('reliability history records', () => {
  it('appends samples per project and returns the newest first', () => {
    repository.recordReliabilitySample({
      project: 'a',
      sampledAt: '2026-11-03T10:00:00.000Z',
      revision: 'r1',
      payload: payload(),
    })
    repository.recordReliabilitySample({
      project: 'a',
      sampledAt: '2026-11-03T10:05:00.000Z',
      revision: 'r2',
      payload: payload({ candidateBuilds: 2 }),
    })
    repository.recordReliabilitySample({
      project: 'b',
      sampledAt: '2026-11-03T10:06:00.000Z',
      revision: 'r3',
      payload: payload(),
    })

    const samples = repository.reliabilitySamples('a')
    expect(samples.map((sample) => sample.sampledAt)).toEqual([
      '2026-11-03T10:05:00.000Z',
      '2026-11-03T10:00:00.000Z',
    ])
    const newest = first(samples)
    expect(newest).toMatchObject({ revision: 'r2', project: 'a', candidateBuilds: 2 })
    expect(newest.sampleId).toBeGreaterThan(newest.sampleId - 1)
    expect(repository.latestReliabilitySample('b')?.revision).toBe('r3')
  })

  it('honours the history limit and reports no sample for an unknown project', () => {
    for (let index = 0; index < 4; index += 1) {
      repository.recordReliabilitySample({
        project: 'a',
        sampledAt: `2026-11-03T10:0${index}:00.000Z`,
        revision: `r${index}`,
        payload: payload(),
      })
    }
    expect(repository.reliabilitySamples('a', 2)).toHaveLength(2)
    expect(repository.latestReliabilitySample('a')?.revision).toBe('r3')
    expect(repository.latestReliabilitySample('missing')).toBeNull()
  })

  it('skips a corrupt payload row instead of showing zero metrics', () => {
    repository.recordReliabilitySample({
      project: 'a',
      sampledAt: '2026-11-03T10:00:00.000Z',
      revision: 'r1',
      payload: payload(),
    })
    repository.db
      .prepare(
        `INSERT INTO reliability_metric_samples (project, sampled_at, revision, payload_json)
         VALUES ('a', '2026-11-03T10:05:00.000Z', 'broken', '{oops')`,
      )
      .run()

    const samples = repository.reliabilitySamples('a')
    expect(samples).toHaveLength(1)
    expect(first(samples).revision).toBe('r1')
    // 最新一行损坏时按“没有可用样本”处理，采样器会补写一条，而不是拿旧值冒充最新。
    expect(repository.latestReliabilitySample('a')).toBeNull()
  })
})

describe('reliability sampling', () => {
  it('records the first sample immediately and then only when metrics change', async () => {
    let now = new Date(NOW)
    const instance = dashboard(() => now)

    expect(await instance.recordSampleIfDue()).toBe(true)
    expect(repository.reliabilitySamples(PROJECT)).toHaveLength(1)
    expect(first(repository.reliabilitySamples(PROJECT)).verification.total).toBe(0)

    expect(await instance.recordSampleIfDue()).toBe(false)

    verification('req-a', 'pass', '2026-11-03T10:00:20.000Z')
    now = new Date('2026-11-03T10:00:30.000Z')
    // 变化立刻可见，但两次采样至少间隔 1 分钟，避免每个请求都写一行。
    expect(await instance.recordSampleIfDue()).toBe(false)

    now = new Date('2026-11-03T10:01:05.000Z')
    expect(await instance.recordSampleIfDue()).toBe(true)
    expect(repository.reliabilitySamples(PROJECT)).toHaveLength(2)
    expect(first(repository.reliabilitySamples(PROJECT)).verification).toEqual({
      pass: 1,
      total: 1,
      rate: 100,
    })
  })

  it('pins each sample to the snapshot measurement point', async () => {
    writeLatest(
      snapshotJson({
        generatedAt: '2026-11-03T09:00:00.000Z',
        git: { head: 'abc123', branch: 'main', dirty: false },
      }),
    )
    let now = new Date(NOW)
    const instance = dashboard(() => now)
    // 测量点之后产生的记录不进入样本，也不改变整页版本。
    verification('req-late', 'pass', '2026-11-03T09:30:00.000Z')

    expect(await instance.recordSampleIfDue()).toBe(true)
    const sample = first(repository.reliabilitySamples(PROJECT))
    expect(sample).toMatchObject({ asOf: '2026-11-03T09:00:00.000Z', commit: 'abc123' })
    expect(sample.verification.total).toBe(0)

    now = new Date(now.getTime() + 30_000)
    expect(await instance.recordSampleIfDue()).toBe(false)
  })

  it('keeps a heartbeat sample when nothing changed for the heartbeat window', async () => {
    let now = new Date(NOW)
    const instance = dashboard(() => now, { sampleHeartbeatMs: 60 * 60 * 1000 })
    expect(await instance.recordSampleIfDue()).toBe(true)

    now = new Date(now.getTime() + 30 * 60 * 1000)
    expect(await instance.recordSampleIfDue()).toBe(false)

    now = new Date(now.getTime() + 31 * 60 * 1000)
    expect(await instance.recordSampleIfDue()).toBe(true)
    expect(repository.reliabilitySamples(PROJECT)).toHaveLength(2)
  })

  it('reports a stable revision until the underlying facts change', async () => {
    const instance = dashboard(() => NOW)
    const first = await instance.report('all')
    expect((await instance.report('all')).revision).toBe(first.revision)

    verification('req-a', 'pass', '2026-11-03T10:00:00.000Z')
    const changed = await instance.report('all')
    expect(changed.revision).not.toBe(first.revision)
    expect(changed.runtime.verification.total).toBe(1)
  })

  it('returns recorded samples and compact snapshot history with the report', async () => {
    repository.recordReliabilitySample({
      project: PROJECT,
      sampledAt: '2026-11-03T10:00:00.000Z',
      revision: 'r1',
      payload: payload(),
    })
    writeHistory('2026-11-02T09-00-00-000Z-aaa111.json', snapshotJson())
    writeHistory(
      '2026-11-03T09-00-00-000Z-bbb222.json',
      snapshotJson({
        generatedAt: '2026-11-03T09:00:00.000Z',
        git: { head: 'bbb222', branch: 'main', dirty: false },
      }),
    )
    writeHistory('broken.json', '{oops')

    const instance = dashboard(() => NOW)
    const report = await instance.report('all')
    expect(report.history.samples).toHaveLength(1)
    expect(first(report.history.samples).revision).toBe('r1')
    expect(report.history.snapshots).toHaveLength(2)
    expect(first(report.history.snapshots).generatedAt).toBe('2026-11-03T09:00:00.000Z')
    expect(first(report.history.snapshots).commit).toBe('bbb222')
    expect(first(report.history.snapshots).gates.pass).toBe(1)
    expect(report.history.snapshots[1]?.generatedAt).toBe('2026-11-02T09:00:00.000Z')
    expect(report.history.sampleLimit).toBeGreaterThan(0)
    expect(report.history.snapshotHistoryLimit).toBeGreaterThan(0)

    // 第二次读取复用历史缓存，结果一致。
    expect((await instance.report('all')).history.snapshots).toEqual(report.history.snapshots)
  })

  it('limits the snapshot history to the newest entries', async () => {
    for (let index = 1; index <= 3; index += 1) {
      writeHistory(
        `2026-11-0${index}T09-00-00-000Z-c${index}.json`,
        snapshotJson({
          generatedAt: `2026-11-0${index}T09:00:00.000Z`,
          git: { head: `c${index}`, branch: 'main', dirty: false },
        }),
      )
    }
    const report = await dashboard(() => NOW, { snapshotHistoryLimit: 2 }).report('all')
    expect(report.history.snapshots.map((point) => point.commit)).toEqual(['c3', 'c2'])
  })
})

describe('snapshot read failures and commit-distance cache', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })
  it('distinguishes an unreadable path from a missing quality snapshot', async () => {
    const file = join(dir, 'not-a-directory')
    writeFileSync(file, 'x')
    const instance = new ReliabilityDashboard({
      project: PROJECT,
      projectPath: dir,
      repository,
      now: () => NOW,
      snapshotPath: join(file, 'latest.json'),
      currentHead: () => Promise.resolve(null),
    })
    const { snapshot } = await instance.report('all')
    expect(snapshot.availability).toBe('invalid')
    expect(snapshot.error).toContain('无法读取质量快照')
    expect(snapshot.warnings).toContain(snapshot.error)
  })

  it.each([
    { code: 0, stdout: '4', distance: 4 },
    { code: 1, stdout: '', distance: null },
  ])(
    'reuses the measured or unavailable distance only for the same commit pair (%#)',
    async ({ code, stdout, distance }) => {
      writeLatest(snapshotJson({ git: { head: 'a'.repeat(40), branch: 'main', dirty: false } }))
      const git = vi.spyOn(workspace, 'git').mockResolvedValue({ code, stdout, stderr: '' })
      let head = 'b'.repeat(40)
      const instance = new ReliabilityDashboard({
        project: PROJECT,
        projectPath: dir,
        repository,
        now: () => NOW,
        currentHead: () => Promise.resolve(head),
      })
      expect((await instance.report('all')).snapshot.behindCommits).toBe(distance)
      git.mockResolvedValue({ code: 0, stdout: '7', stderr: '' })
      expect((await instance.report('all')).snapshot.behindCommits).toBe(distance)
      head = 'c'.repeat(40)
      expect((await instance.report('all')).snapshot.behindCommits).toBe(7)
    },
  )

  it('finds the default report when an older profile carries an empty snapshot path', async () => {
    const config = resolveConfig(
      { project: PROJECT, projectPath: dir, recordsRoot: join(dir, 'records') },
      dir,
    )
    writeLatest(snapshotJson())
    const report = await reliabilityReport(
      repository,
      { ...config, reliabilitySnapshot: '' },
      () => NOW,
      'all',
    )
    expect(report.snapshot.path).toBe(join(dir, 'reports', 'reliability', 'latest.json'))
    expect(report.snapshot.commit).toBe('aaa111')
  })
})
