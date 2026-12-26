import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asRecord, parseJsonObject } from '../domain/json.js'
import { observationBatchOf } from '../domain/architecture-observations.js'
import { architectureCommitOf } from '../records/architecture-metrics.js'
import {
  architectureSyncStatus,
  invalidWindowCommits,
  libraryStamp,
  mainlineOrderMatches,
  missingMainline,
  type MainlinePoint,
  type ArchitectureSyncStatus,
} from '../records/architecture-mainline.js'
import type { Repository } from '../records/repository.js'
import { libraryArchitectureEvidence, observationGraph } from './architecture-library.js'
import { runCommand } from './workspace.js'
import {
  currentMainline,
  architectureWriter,
  failureStatus,
  historyPath,
  mainlineInputs,
  neededPoints,
  scanPath,
  windowAuditBaseAt,
  type MainlineInputs,
  type MainlineConfig,
} from './architecture-mainline.js'

interface Collection {
  repo: Repository
  config: MainlineConfig
  target: MainlineInputs
  gaps: MainlinePoint[]
  signal: AbortSignal
  auditWindows: boolean
}

async function collect(job: Collection, script: string, args: string[]) {
  job.signal.throwIfAborted()
  const result = await runCommand(process.execPath, [script, ...args], job.config.projectPath, {
    signal: job.signal,
    timeoutMs: 900_000,
  })
  job.signal.throwIfAborted()
  if (result.code !== 0) throw new Error(result.stderr.trim().split('\n')[0] ?? '主线架构采集失败')
  return result.stdout
}

function reading(job: Collection, raw: unknown, index: number) {
  const source = asRecord(raw)
  const point = architectureCommitOf(raw)
  const expected = job.gaps[index]
  if (
    !point ||
    !source ||
    !expected ||
    point.commit !== expected.sha ||
    point.parentCommit !== expected.parent ||
    point.committedAt !== expected.at
  )
    throw new Error('主线与基础读数的提交或第一父身份不符')
  if (
    point.policySha256 !== job.target.policyHash ||
    point.observations?.['scan-coverage'] !== 1 ||
    point.measurementSha256 === undefined ||
    point.checkerSha256 === null
  )
    throw new Error('主线扫描不完整或契约不匹配 ' + point.commit)
  return attachEvidence(job, source, point)
}

function attachEvidence(
  job: Collection,
  source: Record<string, unknown>,
  point: NonNullable<ReturnType<typeof architectureCommitOf>>,
) {
  const graph = observationGraph(source['libraryGraph'])
  const rawBatches = source['observationBatches']
  if (!Array.isArray(rawBatches) || graph.length !== point.metrics?.modules)
    throw new Error('主线缺少依赖图或观测批次')
  const batches = rawBatches.map(observationBatchOf)
  if (batches.some((b) => b.commit !== point.commit)) throw new Error('观测批次提交不匹配')
  const library = libraryArchitectureEvidence(job.repo, job.config, {
    commit: point.commit,
    graph,
    at: new Date().toISOString(),
    isHead: point.commit === job.target.head,
  })
  return {
    point: { ...point, evidence: { ...point.evidence, 'library-mapping-review': library.review } },
    batches,
    library: library.batches,
  }
}

function assertStillCurrent(job: Collection) {
  job.signal.throwIfAborted()
  const current = execFileSync(
    'git',
    ['--no-replace-objects', 'show-ref', '--verify', '--hash', 'refs/heads/main'],
    { cwd: job.config.projectPath, encoding: 'utf8', timeout: 5000, stdio: 'pipe' },
  ).trim()
  if (current !== job.target.head) throw new Error('主线已更新，等待重新采集')
  const stamp = libraryStamp(job.repo.architectureP1.db, job.config.project).all
  if (stamp !== job.target.library) throw new Error('需求库或复核证据已更新，等待重新采集')
}

function publish(
  job: Collection,
  readings: ReturnType<typeof reading>[],
  stage: string,
  done: () => void,
) {
  const {
    repo,
    target,
    config: { project },
  } = job
  const db = repo.architectureP1.db
  const selected = job.gaps.map((p) => p.sha)
  const source = repo.architectureMetrics
  const historical = new Map(source.history(project).map((item) => [item.commit, item]))
  const all = target.points.map(
    ({ sha }) => readings.find((r) => r.point.commit === sha)?.point ?? historical.get(sha),
  )
  assertStillCurrent(job)
  repo.architectureP1.publishStaged(stage, project, { commit: target.head, selected }, () => {
    source.replaceHistory(project, all)
    const stamp = db.prepare(
      `UPDATE architecture_p1_snapshots SET payload_json=json_set(payload_json,'$.syncInput',?,'$.syncLibrary',?) WHERE project=? AND commit_sha=? AND generated_at=(SELECT generated_at FROM architecture_p1_runs WHERE project=? AND ref_commit=?)`,
    )
    for (const p of job.gaps) {
      if (stamp.run(p.key, target.library, project, p.sha, project, target.head).changes !== 1)
        throw new Error('主线明细与批次时间不匹配')
    }
    for (const r of readings) {
      repo.architectureObservations.replaceLibraryBatches(project, r.point.commit, r.library)
      repo.architectureObservations.replaceEvaluatorBatches(project, r.point.commit, r.batches)
    }
    const missing = missingMainline(db, project, target.points)
    if (missing.length || !mainlineOrderMatches(db, project, target.points))
      throw new Error('主线发布校验未通过，缺少完整明细 ' + (missing[0]?.sha ?? target.head))
    if (job.auditWindows && invalidWindowCommits(db, project, selected).size !== 0)
      throw new Error('主线发布校验未通过，窗口正文损坏')
    assertStillCurrent(job)
    done()
  })
}

function cacheCounts(summary: Record<string, unknown>) {
  const hits = asRecord(summary['cacheHits'])?.['snapshots']
  const total = summary['snapshotReads']
  if (
    typeof hits !== 'number' ||
    typeof total !== 'number' ||
    hits < 0 ||
    hits > total ||
    total < 1
  )
    throw new Error('缓存读数无效')
  return { cacheHits: hits, cacheTotal: total }
}

function readyStatus(status: ArchitectureSyncStatus, total: number): ArchitectureSyncStatus {
  const auditBase =
    status.auditWindows === true
      ? new Date().toISOString()
      : (windowAuditBaseAt(status) ?? new Date().toISOString())
  return {
    ...status,
    state: 'ready',
    total,
    complete: total,
    attempts: 0,
    windowAuditBaseAt: auditBase,
    auditWindows: undefined,
  }
}

function scanningStatus(
  head: string,
  startedAt: string,
  previous?: ArchitectureSyncStatus,
): ArchitectureSyncStatus {
  const auditBase = windowAuditBaseAt(previous)
  const same = previous?.head === head
  return {
    head,
    state: 'scan',
    total: same ? previous.total : 0,
    complete: same ? previous.complete : 0,
    updatedAt: startedAt,
    startedAt,
    ...(same ? { attempts: previous.attempts ?? 0 } : {}),
    ...(auditBase === undefined ? {} : { windowAuditBaseAt: auditBase }),
    ...(previous?.lastSuccessAt === undefined ? {} : { lastSuccessAt: previous.lastSuccessAt }),
    ...(same && previous.auditWindows === true ? { auditWindows: true } : {}),
  }
}

async function runBatch(
  job: Collection,
  stage: string,
  progress: (status: ArchitectureSyncStatus) => void,
  initial: ArchitectureSyncStatus,
) {
  const { target, config, repo } = job
  const tip = target.points.at(-1)
  if (tip && job.gaps.at(-1)?.sha !== target.head) job.gaps.push(tip)
  const selected = job.gaps.map((p) => p.sha).join(',')
  const raw: unknown = JSON.parse(
    await collect(job, scanPath, ['--mainline', target.head, '--selected', selected]),
  )
  if (!Array.isArray(raw) || raw.length !== job.gaps.length)
    throw new Error('基础读数数量与主线缺口不符')
  const readings = raw.map((point: unknown, index) => reading(job, point, index))
  progress({ ...initial, state: 'history' })
  const reuse = repo.architectureP1.db.location()
  const summary = parseJsonObject(
    await collect(job, historyPath, [
      '--db',
      stage,
      '--project',
      config.project,
      '--ref',
      target.head,
      '--limit',
      '90',
      '--mainline-only',
      selected,
      '--library-root',
      config.recordsRoot,
      ...(reuse !== null ? ['--reuse-db', reuse] : []),
    ]),
  )
  if (summary['project'] !== config.project || summary['ref'] !== target.head)
    throw new Error('P1 主线结果身份不匹配')
  const cache = cacheCounts(summary)
  progress({ ...initial, state: 'publish', ...cache })
  publish(job, readings, stage, () =>
    progress(
      readyStatus(
        { ...initial, lastSuccessAt: new Date().toISOString(), ...cache },
        target.points.length,
      ),
    ),
  )
}

export async function syncArchitectureMainline(
  repo: Repository,
  config: MainlineConfig,
  head: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if ((await currentMainline(config.projectPath)) !== head) throw new Error('主线与计划提交不符')
  const db = repo.architectureP1.db
  const lease = architectureWriter(repo, config.project)
  if (!lease) throw new Error('本项目正在评估架构度量')
  let dir: string | undefined
  const start = Date.now()
  const startedAt = new Date(start).toISOString()
  let status = scanningStatus(head, startedAt)
  function update(next: ArchitectureSyncStatus) {
    signal.throwIfAborted()
    const nextStatus = {
      ...next,
      updatedAt: new Date().toISOString(),
      elapsedMs: Date.now() - start,
    }
    lease?.guard(nextStatus)
    status = nextStatus
  }
  try {
    const prev = architectureSyncStatus(db, config.project)
    status = scanningStatus(head, startedAt, prev)
    const auditWindows = status.auditWindows === true
    const target = await mainlineInputs(repo, config, head)
    const gaps = neededPoints(repo, config.project, target, auditWindows)
    const job = { repo, config, target, gaps, signal, auditWindows }
    const total = target.points.length
    if (!gaps.length) {
      if (auditWindows) assertStillCurrent(job)
      if (auditWindows || prev?.state !== 'ready' || prev.head !== head)
        update(readyStatus(status, total))
      return
    }
    update({ ...status, total, complete: total - gaps.length })
    dir = mkdtempSync(join(tmpdir(), 'forgeloop-mainline-'))
    await runBatch(job, join(dir, 'stage.sqlite'), update, status)
  } catch (error) {
    lease.guard(failureStatus(status, error))
    throw error
  } finally {
    lease.release()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
}
