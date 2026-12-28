import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import {
  architectureSyncStatus,
  claimArchitectureWrite,
  libraryStamp,
  queueArchitectureSync,
} from '../src/records/architecture-mainline.js'
import { syncArchitectureMainline } from '../src/runtime/architecture-collector.js'
import type { CommandResult } from '../src/runtime/workspace.js'

const mainlineMocks = vi.hoisted(() => ({
  currentMainline: vi.fn(),
  mainlineInputs: vi.fn(),
}))
const workspaceMocks = vi.hoisted(() => ({ runCommand: vi.fn() }))
const processMocks = vi.hoisted(() => ({ execFileSync: vi.fn() }))

vi.mock('../src/runtime/architecture-mainline.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime/architecture-mainline.js')>()
  return { ...actual, ...mainlineMocks }
})

vi.mock('../src/runtime/workspace.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/runtime/workspace.js')>()
  return { ...actual, ...workspaceMocks }
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, execFileSync: processMocks.execFileSync }
})

const project = 'guards'
const first = '1'.repeat(40)
const tip = '2'.repeat(40)
const other = '3'.repeat(40)
const policy = 'a'.repeat(64)
const measurement = 'b'.repeat(64)
const checker = 'c'.repeat(64)
const atFirst = '2026-03-01T00:00:00.000Z'
const atTip = '2026-03-02T00:00:00.000Z'
const generatedAt = '2026-03-04T00:00:00.000Z'

interface FixturePoint {
  readonly sha: string
  readonly parent: string | null
  readonly at: string
  readonly key: string
}

const tipPoint: FixturePoint = { sha: tip, parent: null, at: atTip, key: 'key-tip' }

let root: string
let repo: Repository

function config() {
  return { project, projectPath: root, recordsRoot: join(root, 'records') }
}

function currentLibrary() {
  return libraryStamp(repo.architectureP1.db, project).all
}

function target(points: readonly FixturePoint[] = [tipPoint], library = currentLibrary()) {
  return { points, head: tip, policyHash: policy, library }
}

function state() {
  return architectureSyncStatus(repo.architectureP1.db, project)
}

function canClaim() {
  const lease = claimArchitectureWrite(repo.architectureP1.db, project)
  lease?.release()
  return lease !== undefined
}

function fitness() {
  return ['layers', 'cycles', 'coverage', 'budget'].map((id) => ({
    id,
    status: 'passed',
    observed: 0,
    threshold: 0,
  }))
}

function graph() {
  return [{ path: 'packages/forgeloop/src/service.ts', layer: 'domain', dependsOn: [] }]
}

function batch(commit: string) {
  return {
    metric: 'required-relations',
    cohort: 'relations',
    commit,
    from: atTip,
    to: atTip,
    source: { kind: 'contract', ref: 'Git ' + commit + ' / collector edges' },
    completeness: 'complete',
    samples: [{ id: 'ship', at: atTip, values: { missing: 1, expected: 2 } }],
  }
}

function scanPoint(point: FixturePoint, changes: Record<string, unknown> = {}) {
  return {
    commit: point.sha,
    parentCommit: point.parent,
    committedAt: point.at,
    policySha256: policy,
    checkerSha256: checker,
    measurementSha256: measurement,
    observations: { 'scan-coverage': 1 },
    metrics: { modules: 1, dependencyEdges: 0, crossLayerEdges: 0 },
    fitnessFunctions: fitness(),
    libraryGraph: graph(),
    observationBatches: [],
    ...changes,
  }
}

function summary(changes: Record<string, unknown> = {}) {
  return {
    project,
    ref: tip,
    snapshotReads: 4,
    cacheHits: { snapshots: 1 },
    ...changes,
  }
}

function ok(value: unknown): CommandResult {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { code: 0, stdout: text, stderr: '' }
}

function fail(stderr: string): CommandResult {
  return { code: 1, stdout: '', stderr }
}

function useTarget(points: readonly FixturePoint[] = [tipPoint], library = currentLibrary()) {
  mainlineMocks.currentMainline.mockResolvedValue(tip)
  mainlineMocks.mainlineInputs.mockResolvedValue(target(points, library))
}

function useCommands(
  scan: () => CommandResult,
  history: () => CommandResult = () => ok(summary()),
) {
  workspaceMocks.runCommand.mockImplementation((_command: string, args: readonly string[]) => {
    const script = args[0] ?? ''
    if (script.endsWith('architecture-evaluator.js')) return Promise.resolve(scan())
    if (script.endsWith('architecture-p1.js')) return Promise.resolve(history())
    throw new Error('unexpected external command')
  })
}

function sync(signal: AbortSignal = new AbortController().signal) {
  return syncArchitectureMainline(repo, config(), tip, signal)
}

function succeedWithStage() {
  workspaceMocks.runCommand.mockImplementation((_command: string, args: readonly string[]) => {
    if (args[0]?.endsWith('architecture-evaluator.js') === true)
      return Promise.resolve(ok([scanPoint(tipPoint)]))
    writeStage(stagePath(args), 'moved')
    return Promise.resolve(ok(summary()))
  })
}

function tableCount(table: string, commit = tip) {
  return (
    repo.architectureP1.db
      .prepare('SELECT count(*) AS n FROM ' + table + ' WHERE project=? AND commit_sha=?')
      .get(project, commit)?.['n'] ?? -1
  )
}

type StageCase = 'incomplete' | 'ambiguous' | 'moved'
function writeStage(path: string, mode: StageCase) {
  const db = Database.open(path)
  try {
    const store = new Repository(db).architectureP1
    store.recordRun({ project, refCommit: tip, generatedAt, payload: { ref: tip } })
    const versions = mode === 'ambiguous' ? ['v1', 'v2'] : ['v1']
    for (const algorithmVersion of versions) {
      store.replaceSnapshot({
        project,
        commit: tip,
        algorithmVersion,
        generatedAt,
        payload: {
          commit: tip,
          parent: null,
          committedAt: atTip,
          fileCount: 1,
          functionCount: 0,
          riskRows: 0,
          hotspotRows: 0,
          evaluatorDigests: {
            policySha256: policy,
            checkerSha256: checker,
            measurementSha256: measurement,
          },
        },
      })
    }
    db.prepare(
      'INSERT INTO architecture_p1_cache(project,scope,cache_key,checksum,payload) VALUES(?,?,?,?,?)',
    ).run(project, 'scope', 'staged', 'checksum', Buffer.from('stage'))
    if (mode !== 'moved') return
    db.prepare(
      `INSERT INTO architecture_file_complexity
       (project,commit_sha,path,layer,sloc,function_count,class_count,interface_count,
        type_alias_count,public_exports,cyclomatic_sum,cognitive_sum,max_nesting_depth,
        huge_function_count,high_complexity_count,high_cognitive_count,payload_json)
       VALUES (?,?,'packages/forgeloop/src/service.ts','domain',1,0,0,0,0,1,0,0,0,0,0,0,'{}')`,
    ).run(project, tip)
    for (const key of [
      'last-10-commits',
      'last-30-commits',
      'last-90-commits',
      'last-7-days',
      'last-30-days',
      'last-90-days',
      'range:' + tip + '..' + tip,
    ]) {
      for (const table of ['architecture_evolution_windows', 'architecture_weighted_propagation']) {
        db.prepare('INSERT INTO ' + table + ' VALUES(?,?,?,?,?,?)').run(
          project,
          tip,
          key,
          'v1',
          'measured',
          '{}',
        )
      }
    }
    db.prepare('INSERT INTO architecture_semantic_mappings VALUES(?,?,?,?)').run(
      project,
      tip,
      'v1',
      JSON.stringify({ counts: {} }),
    )
  } finally {
    db.close()
  }
}

function stagePath(args: readonly string[]) {
  const index = args.indexOf('--db')
  const path = args[index + 1]
  if (index < 0 || path === undefined || path === '') throw new Error('missing stage path')
  return path
}

beforeEach(() => {
  vi.clearAllMocks()
  mainlineMocks.currentMainline.mockReset()
  mainlineMocks.mainlineInputs.mockReset()
  workspaceMocks.runCommand.mockReset()
  processMocks.execFileSync.mockReset()
  processMocks.execFileSync.mockImplementation(() => tip + '\n')
  root = mkdtempSync(join(tmpdir(), 'fl-collector-guards-'))
  repo = new Repository(Database.open(join(root, 'records', 'projects', project, 'records.sqlite')))
  useTarget()
})

afterEach(() => {
  repo.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

it('stops an already aborted sync before reading mainline or claiming the writer', async () => {
  const controller = new AbortController()
  controller.abort(new Error('提前取消'))
  await expect(sync(controller.signal)).rejects.toThrow('提前取消')
  expect(mainlineMocks.currentMainline).not.toHaveBeenCalled()
  expect(mainlineMocks.mainlineInputs).not.toHaveBeenCalled()
  expect(workspaceMocks.runCommand).not.toHaveBeenCalled()
  expect(state()).toBeUndefined()
  expect(canClaim()).toBe(true)
})

it('records cancellation at status updates and after scan completion without publishing', async () => {
  const updateController = new AbortController()
  mainlineMocks.mainlineInputs.mockImplementation(() => {
    updateController.abort(new Error('更新时取消'))
    return Promise.resolve(target())
  })
  await expect(sync(updateController.signal)).rejects.toThrow('更新时取消')
  expect(workspaceMocks.runCommand).not.toHaveBeenCalled()
  expect(state()).toMatchObject({
    state: 'failed',
    head: tip,
    attempts: 1,
    error: '更新时取消',
  })
  expect(canClaim()).toBe(true)

  const scanController = new AbortController()
  useTarget()
  useCommands(() => {
    scanController.abort(new Error('扫描后取消'))
    return ok([scanPoint(tipPoint)])
  })
  await expect(sync(scanController.signal)).rejects.toThrow('扫描后取消')
  expect(workspaceMocks.runCommand).toHaveBeenCalledTimes(1)
  expect(state()).toMatchObject({ state: 'failed', error: '扫描后取消' })
  expect(repo.architectureP1.snapshots(project)).toEqual([])
  expect(repo.architectureP1.runs(project)).toEqual([])
  expect(canClaim()).toBe(true)
})

it('persists input failures when reading the mainline target', async () => {
  mainlineMocks.currentMainline.mockResolvedValue(tip)
  mainlineMocks.mainlineInputs.mockRejectedValue(new Error('主线提交信息不完整'))
  await expect(sync()).rejects.toThrow('主线提交信息不完整')
  expect(workspaceMocks.runCommand).not.toHaveBeenCalled()
  expect(state()).toMatchObject({ state: 'failed', error: '主线提交信息不完整' })
  expect(canClaim()).toBe(true)
})

it('stores first-line process errors with redaction and rejects malformed collector output', async () => {
  useTarget()
  useCommands(() => fail('scan failed\ntrace line'))
  await expect(sync()).rejects.toThrow('scan failed')
  expect(state()).toMatchObject({ state: 'failed', error: 'scan failed', attempts: 1 })
  expect(repo.architectureP1.snapshots(project)).toEqual([])

  useCommands(
    () => ok([scanPoint(tipPoint)]),
    () => fail('history token=private\nstack'),
  )
  await expect(sync()).rejects.toThrow('history token=private')
  expect(state()).toMatchObject({
    state: 'failed',
    error: 'history token=[REDACTED]',
    attempts: 2,
  })
  expect(repo.architectureP1.snapshots(project)).toEqual([])

  useCommands(() => ok('not-json'))
  await expect(sync()).rejects.toBeInstanceOf(SyntaxError)
  expect(state()?.state).toBe('failed')

  useCommands(
    () => ok([scanPoint(tipPoint)]),
    () => ok('not-json'),
  )
  await expect(sync()).rejects.toBeInstanceOf(SyntaxError)
  expect(state()?.state).toBe('failed')
  expect(repo.architectureMetrics.history(project)).toEqual([])
  expect(canClaim()).toBe(true)
})

it('reports a stable collector failure when the process writes no stderr', async () => {
  useTarget()
  useCommands(() => fail(''))

  await expect(sync()).rejects.toThrow('主线架构采集失败')
  expect(state()).toMatchObject({ state: 'failed', error: '主线架构采集失败', attempts: 1 })
})

it('omits a reuse database argument when the records database has no file location', async () => {
  repo.close()
  repo = new Repository(Database.open(':memory:'))
  useTarget()
  const historyArgs: (readonly string[])[] = []
  workspaceMocks.runCommand.mockImplementation((_command: string, args: readonly string[]) => {
    if (args[0]?.endsWith('architecture-evaluator.js') === true)
      return Promise.resolve(ok([scanPoint(tipPoint)]))
    historyArgs.push([...args])
    writeStage(stagePath(args), 'moved')
    return Promise.resolve(ok(summary()))
  })

  await sync()
  expect(historyArgs).toHaveLength(1)
  expect(historyArgs[0]).not.toContain('--reuse-db')
  expect(state()).toMatchObject({ state: 'ready', head: tip, total: 1, complete: 1 })
})

it('starts attempts from zero when a queued receipt has no attempt count', async () => {
  queueArchitectureSync(repo.architectureP1.db, project, {
    head: tip,
    state: 'queued',
    total: 1,
    complete: 0,
    updatedAt: '2026-03-04T00:00:00.000Z',
  })
  useTarget()
  succeedWithStage()

  await sync()
  expect(state()).toMatchObject({ state: 'ready', head: tip, attempts: 0, total: 1, complete: 1 })
})

it('promotes a queued receipt to ready when complete details are already published', async () => {
  useTarget()
  succeedWithStage()
  await sync()
  const ready = state()
  if (ready === undefined) throw new Error('expected ready state')
  expect(ready).toMatchObject({ state: 'ready', head: tip, total: 1, complete: 1 })
  queueArchitectureSync(repo.architectureP1.db, project, { ...ready, state: 'queued' })
  expect(state()).toMatchObject({ state: 'queued', head: tip })
  workspaceMocks.runCommand.mockReset()
  workspaceMocks.runCommand.mockImplementation(() => {
    throw new Error('不应重新采集')
  })

  await sync()
  expect(workspaceMocks.runCommand).not.toHaveBeenCalled()
  expect(state()).toMatchObject({
    state: 'ready',
    head: tip,
    total: 1,
    complete: 1,
    attempts: 0,
  })
})

it('rejects a published history whose commit order no longer matches the mainline chain', async () => {
  useTarget()
  succeedWithStage()
  repo.architectureP1.db.exec(`
    CREATE TRIGGER skew_commit_point_order AFTER INSERT ON architecture_commit_points
    WHEN NEW.commit_sha = '${tip}'
    BEGIN
      UPDATE architecture_commit_points SET position = 5
      WHERE project = NEW.project AND commit_sha = NEW.commit_sha;
    END;`)

  await expect(sync()).rejects.toThrow('主线发布校验未通过，缺少完整明细 ' + tip)
  expect(state()).toMatchObject({
    state: 'failed',
    head: tip,
    error: '主线发布校验未通过，缺少完整明细 ' + tip,
  })
  expect(repo.architectureP1.snapshots(project)).toEqual([])
  expect(repo.architectureMetrics.history(project)).toEqual([])
  expect(canClaim()).toBe(true)
})

it('rejects scan identity mismatches and incomplete policy readings before history collection', async () => {
  useTarget()
  const cases: { readonly payload: unknown; readonly message: string }[] = [
    { payload: {}, message: '基础读数数量与主线缺口不符' },
    { payload: [], message: '基础读数数量与主线缺口不符' },
    {
      payload: [scanPoint(tipPoint, { commit: other })],
      message: '主线与基础读数的提交或第一父身份不符',
    },
    {
      payload: [scanPoint(tipPoint, { parentCommit: first })],
      message: '主线与基础读数的提交或第一父身份不符',
    },
    {
      payload: [scanPoint(tipPoint, { committedAt: atFirst })],
      message: '主线与基础读数的提交或第一父身份不符',
    },
    {
      payload: [scanPoint(tipPoint, { commit: '' })],
      message: '主线与基础读数的提交或第一父身份不符',
    },
    {
      payload: [scanPoint(tipPoint, { policySha256: 'f'.repeat(64) })],
      message: '主线扫描不完整或契约不匹配 ' + tip,
    },
    {
      payload: [scanPoint(tipPoint, { observations: { 'scan-coverage': 0 } })],
      message: '主线扫描不完整或契约不匹配 ' + tip,
    },
    {
      payload: [scanPoint(tipPoint, { measurementSha256: undefined })],
      message: '主线与基础读数的提交或第一父身份不符',
    },
    {
      payload: [scanPoint(tipPoint, { checkerSha256: null })],
      message: '主线扫描不完整或契约不匹配 ' + tip,
    },
  ]
  for (const item of cases) {
    useCommands(() => ok(item.payload))
    await expect(sync()).rejects.toThrow(item.message)
    expect(state()?.state).toBe('failed')
    expect(repo.architectureP1.snapshots(project)).toEqual([])
    expect(repo.architectureMetrics.history(project)).toEqual([])
  }
})

it('rejects incomplete graphs, malformed graph nodes and mismatched observation batches', async () => {
  useTarget()
  const cases: { readonly payload: unknown; readonly message: string }[] = [
    {
      payload: [
        scanPoint(tipPoint, {
          metrics: { modules: 2, dependencyEdges: 0, crossLayerEdges: 0 },
        }),
      ],
      message: '主线缺少依赖图或观测批次',
    },
    {
      payload: [scanPoint(tipPoint, { libraryGraph: [] })],
      message: '主线缺少依赖图或观测批次',
    },
    {
      payload: [scanPoint(tipPoint, { libraryGraph: null })],
      message: '主线缺少依赖图或观测批次',
    },
    {
      payload: [scanPoint(tipPoint, { observationBatches: {} })],
      message: '主线缺少依赖图或观测批次',
    },
    {
      payload: [
        scanPoint(tipPoint, {
          libraryGraph: [{ path: 1, layer: 'domain', dependsOn: [] }],
        }),
      ],
      message: '无效的提交依赖图',
    },
    {
      payload: [scanPoint(tipPoint, { observationBatches: [batch(other)] })],
      message: '观测批次提交不匹配',
    },
    {
      payload: [
        scanPoint(tipPoint, {
          observationBatches: [{ ...batch(tip), metric: 'unknown-metric' }],
        }),
      ],
      message: '未登记的架构指标 unknown-metric',
    },
  ]
  for (const item of cases) {
    useCommands(() => ok(item.payload))
    await expect(sync()).rejects.toThrow(item.message)
    expect(state()?.state).toBe('failed')
    expect(repo.architectureP1.snapshots(project)).toEqual([])
    expect(repo.architectureMetrics.history(project)).toEqual([])
  }
})

it('rejects P1 identity mismatches and invalid cache counter shapes before publication', async () => {
  useTarget()
  const cases: { readonly value: Record<string, unknown>; readonly message: string }[] = [
    { value: summary({ project: 'other' }), message: 'P1 主线结果身份不匹配' },
    { value: summary({ ref: other }), message: 'P1 主线结果身份不匹配' },
    {
      value: summary({ snapshotReads: 0, cacheHits: { snapshots: 0 } }),
      message: '缓存读数无效',
    },
    {
      value: summary({ snapshotReads: 4, cacheHits: { snapshots: 5 } }),
      message: '缓存读数无效',
    },
    {
      value: summary({ snapshotReads: 4, cacheHits: { snapshots: -1 } }),
      message: '缓存读数无效',
    },
    {
      value: summary({ snapshotReads: '4', cacheHits: { snapshots: 1 } }),
      message: '缓存读数无效',
    },
    { value: summary({ snapshotReads: 4, cacheHits: {} }), message: '缓存读数无效' },
    {
      value: summary({ snapshotReads: 4, cacheHits: { snapshots: '1' } }),
      message: '缓存读数无效',
    },
    { value: summary({ snapshotReads: 4, cacheHits: null }), message: '缓存读数无效' },
    { value: summary({ snapshotReads: 4, cacheHits: undefined }), message: '缓存读数无效' },
  ]
  for (const item of cases) {
    useCommands(
      () => ok([scanPoint(tipPoint)]),
      () => ok(item.value),
    )
    await expect(sync()).rejects.toThrow(item.message)
    expect(state()).toMatchObject({ state: 'failed', head: tip })
    expect(state()?.cacheHits).toBeUndefined()
    expect(state()?.cacheTotal).toBeUndefined()
    expect(repo.architectureP1.snapshots(project)).toEqual([])
  }
})

it('records publish progress cache counters then rejects a changed library stamp before writing', async () => {
  useTarget([tipPoint], 'f'.repeat(64))
  useCommands(
    () => ok([scanPoint(tipPoint)]),
    () => ok(summary({ snapshotReads: 4, cacheHits: { snapshots: 2 } })),
  )
  await expect(sync()).rejects.toThrow('需求库或复核证据已更新，等待重新采集')
  expect(state()).toMatchObject({
    state: 'failed',
    head: tip,
    cacheHits: 2,
    cacheTotal: 4,
  })
  expect(repo.architectureMetrics.history(project)).toEqual([])
  expect(repo.architectureP1.snapshots(project)).toEqual([])
  expect(repo.architectureP1.runs(project)).toEqual([])
  expect(canClaim()).toBe(true)
})

it.each([
  ['incomplete', '主线发布校验未通过，缺少完整明细 ' + tip],
  ['ambiguous', '主线明细与批次时间不匹配'],
  ['moved', '主线已更新，等待重新采集'],
] as const)(
  'rolls back staged data and releases the writer on %s publication',
  async (mode, message) => {
    workspaceMocks.runCommand.mockImplementation((_command: string, args: readonly string[]) => {
      if (args[0]?.endsWith('architecture-evaluator.js') === true)
        return Promise.resolve(ok([scanPoint(tipPoint)]))
      writeStage(stagePath(args), mode)
      return Promise.resolve(ok(summary()))
    })
    if (mode === 'moved')
      processMocks.execFileSync.mockReturnValueOnce(tip).mockReturnValueOnce(other)
    await expect(sync()).rejects.toThrow(message)
    expect(state()).toMatchObject({ state: 'failed', head: tip, error: message })
    expect(repo.architectureMetrics.history(project)).toEqual([])
    expect(repo.architectureP1.snapshots(project)).toEqual([])
    expect(repo.architectureP1.runs(project)).toEqual([])
    expect(tableCount('architecture_observation_batches')).toBe(0)
    expect(tableCount('architecture_file_complexity')).toBe(0)
    expect(
      repo.architectureP1.db
        .prepare('SELECT count(*) AS n FROM architecture_p1_cache WHERE project=?')
        .get(project)?.['n'],
    ).toBe(0)
    expect(canClaim()).toBe(true)
  },
)

it.each([
  [70000, 'history probe'],
  [121000, '架构评估写入权已失效'],
] as const)(
  'protects the lease across synchronous evidence work of %i ms per commit',
  async (delay, message) => {
    const points = [
      { sha: first, parent: null, at: atFirst, key: 'key-first' },
      { ...tipPoint, parent: first },
    ]
    useTarget(points)
    useCommands(
      () => ok(points.map((point) => scanPoint(point))),
      () => fail('history probe'),
    )
    let now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const library = vi.spyOn(repo.libraryStore, 'list').mockImplementation(() => {
      now += delay
      return []
    })
    try {
      await expect(sync()).rejects.toThrow(message)
      expect(repo.architectureMetrics.history(project)).toHaveLength(0)
      expect(canClaim()).toBe(true)
    } finally {
      clock.mockRestore()
      library.mockRestore()
    }
  },
)
