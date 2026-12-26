import {
  currentMainline,
  architectureWriter,
  mainlineInputs,
  neededPoints,
  type MainlineConfig,
} from './architecture-mainline.js'
import { architectureSyncStatus } from '../records/architecture-mainline.js'
import { libraryArchitectureEvidence, observationGraph } from './architecture-library.js'
import { observationBatchOf } from '../domain/architecture-observations.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ForgeLoopConfig } from '../config.js'
import { asRecord, parseJsonObject } from '../domain/json.js'
import { architectureCommitOf, architectureCommitSha } from '../records/architecture-metrics.js'
import type { Repository } from '../records/repository.js'
import { redactText } from './log.js'
import { fail, ok, type OperationResult } from './operation-result.js'
import { headCommit, runCommand } from './workspace.js'

const evaluatorPath = fileURLToPath(
  new URL('../../lib/cli/architecture-evaluator.js', import.meta.url),
)
const p1Path = fileURLToPath(new URL('../../lib/cli/architecture-p1.js', import.meta.url))
interface EvaluationJob {
  commit: string
  ticket: string
  controller: AbortController
  phase: 'scan' | 'history'
}
const underway = new WeakMap<Repository, EvaluationJob>()

function activeJob(repo: Repository, commit: string, ticket: string) {
  const job = underway.get(repo)
  return ticket !== '' && job?.commit === commit && job.ticket === ticket ? job : undefined
}

export function architectureProgress(repo: Repository, commit: string, ticket: string) {
  const job = activeJob(repo, commit, ticket)
  return job ? { phase: job.phase } : null
}

export function cancelArchitectureEvaluation(repo: Repository, commit: string, ticket: string) {
  const job = activeJob(repo, commit, ticket)
  if (!job || job.controller.signal.aborted) return false
  job.controller.abort()
  return true
}

async function reusablePoint(repo: Repository, config: MainlineConfig, commit: string) {
  const status = architectureSyncStatus(repo.architectureP1.db, config.project)
  if (status?.state !== 'ready' || !repo.architectureMetrics.hasPoint(config.project, commit))
    return false
  if ((await currentMainline(config.projectPath)) !== status.head) return false
  const target = await mainlineInputs(repo, config, status.head)
  return (
    target.points.some((p) => p.sha === commit) &&
    !neededPoints(repo, config.project, target).length
  )
}

export async function evaluateArchitecture(
  repo: Repository,
  config: Pick<ForgeLoopConfig, 'project' | 'projectPath' | 'recordsRoot'>,
  commit: string,
  ticket = '',
): Promise<OperationResult> {
  if (!architectureCommitSha(commit)) return fail('bad_request', '需要完整的 Git 提交 SHA')
  if (underway.has(repo)) return fail('busy', '本项目正在评估架构度量')
  const lease = architectureWriter(repo, config.project)
  if (!lease) return fail('busy', '本项目正在评估架构度量')
  const job: EvaluationJob = { commit, ticket, controller: new AbortController(), phase: 'scan' }
  underway.set(repo, job)
  try {
    if (await reusablePoint(repo, config, commit))
      return ok('已复用完整架构度量', { commit, cached: true })
    return await evaluatePoint(repo, config, job, lease.guard)
  } finally {
    underway.delete(repo)
    lease.release()
  }
}

async function evaluatePoint(
  repo: Repository,
  config: MainlineConfig,
  job: EvaluationJob,
  guard: () => void,
) {
  const {
    commit,
    controller: { signal },
  } = job
  const store = repo.architectureMetrics
  if (
    !store.hasPoint(config.project, commit) &&
    (await headCommit(config.projectPath)) !== commit
  ) {
    return fail('not_found', '当前工作区的 HEAD 或架构历史中找不到所选提交')
  }
  const evaluation = await runCommand(
    process.execPath,
    [evaluatorPath, '--commit', commit],
    config.projectPath,
    { timeoutMs: 30_000, signal },
  )
  if (signal.aborted) return fail('cancelled', '架构评估已取消')
  if (evaluation.code !== 0) {
    return fail(
      'evaluation_failed',
      redactText(evaluation.stderr.trim()).slice(0, 600) || '架构评估未完成',
    )
  }
  const result = parseJsonObject(evaluation.stdout)
  const point = architectureCommitOf(result)
  if (
    point?.commit !== commit ||
    point.measurementSha256 === undefined ||
    !point.fitnessFunctions.some(({ status }) => status !== 'unavailable')
  ) {
    return fail('evaluation_failed', '架构评估结果缺少可核验的提交身份或读数')
  }
  const raw = result['observationBatches']
  const observations = Array.isArray(raw) ? raw.map(observationBatchOf) : []
  if (observations.some(({ commit: observed }) => observed !== commit)) {
    return fail('evaluation_failed', '架构观察结果的提交身份不匹配')
  }
  const graph = observationGraph(result['libraryGraph'])
  const isHead = (await headCommit(config.projectPath)) === commit
  const library = libraryArchitectureEvidence(repo, config, {
    graph,
    commit,
    at: new Date().toISOString(),
    isHead,
  })
  job.phase = 'history'
  return await collectP1(config, job, (path) => {
    repo.architectureP1.publishStaged(path, config.project, commit, () => {
      guard()
      store.savePoint(
        config.project,
        { ...point, evidence: { ...point.evidence, 'library-mapping-review': library.review } },
        () => {
          repo.architectureObservations.replaceLibraryBatches(
            config.project,
            commit,
            library.batches,
          )
          repo.architectureObservations.replaceEvaluatorBatches(
            config.project,
            commit,
            observations,
          )
        },
      )
    })
  })
}

async function collectP1(
  config: Pick<ForgeLoopConfig, 'project' | 'projectPath' | 'recordsRoot'>,
  job: EvaluationJob,
  publish: (path: string) => void,
) {
  const {
    commit,
    controller: { signal },
  } = job
  if (signal.aborted) return fail('cancelled', '架构评估已取消')
  const temp = mkdtempSync(join(tmpdir(), 'forgeloop-evaluate-'))
  try {
    const path = join(temp, 'stage.sqlite')
    const collected = await runCommand(
      process.execPath,
      [
        p1Path,
        '--db',
        path,
        '--project',
        config.project,
        '--ref',
        commit,
        '--limit',
        '90',
        '--reference-only',
        '--reuse-db',
        join(config.recordsRoot, 'projects', config.project, 'records.sqlite'),
        '--library-root',
        config.recordsRoot,
      ],
      config.projectPath,
      { timeoutMs: 900_000, signal },
    )
    if (job.controller.signal.aborted) return fail('cancelled', '架构评估已取消')
    if (collected.code !== 0)
      return fail(
        'evaluation_failed',
        redactText(collected.stderr.trim()).slice(-600) || 'P1 评估未完成',
      )
    publish(path)
    return ok('已评估架构度量', { commit })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function compareSelectedArchitecture(
  repo: Repository,
  config: Pick<ForgeLoopConfig, 'project' | 'projectPath'>,
  base: unknown,
  target: string,
): Promise<OperationResult> {
  if (!architectureCommitSha(base) || !architectureCommitSha(target) || base === target)
    return fail('bad_request', '需要两个不同的完整提交')
  const store = repo.architectureMetrics
  if (!store.hasPoint(config.project, base) || !store.hasPoint(config.project, target))
    return fail('not_found', '请先评估两个提交')
  const path = fileURLToPath(new URL('../../lib/cli/architecture-compare.js', import.meta.url))
  const execution = await runCommand(
    process.execPath,
    [path, '--base', base, '--target', target, '--range'],
    config.projectPath,
    120000,
  )
  if (execution.code !== 0)
    return fail('evaluation_failed', redactText(execution.stderr).slice(-400))
  const payload = parseJsonObject(execution.stdout)
  const result = asRecord(payload['result'])
  const version = payload['algorithmVersion']
  if (
    payload['baseCommit'] !== base ||
    payload['targetCommit'] !== target ||
    payload['comparable'] !== true ||
    typeof version !== 'string' ||
    result?.['status'] !== 'measured'
  )
    return fail('evaluation_failed', '没有可比的完整依赖图')
  store.recordComparison({
    project: config.project,
    baseCommit: base,
    targetCommit: target,
    algorithmVersion: version,
    status: 'measured',
    payload,
    createdAt: new Date().toISOString(),
  })
  return comparisonSummary(base, target, result, payload)
}

function comparisonSummary(
  base: string,
  target: string,
  result: Record<string, unknown>,
  payload: Record<string, unknown>,
) {
  const range = asRecord(payload['range'])
  const evolution = asRecord(range?.['evolution'])
  return ok('比较完成', {
    base,
    target,
    common: result['commonModuleCount'],
    before: result['pcFixedBaseline'],
    after: result['pcFixedTarget'],
    added: result['addedReachablePairCount'],
    removed: result['removedReachablePairCount'],
    selected: asRecord(evolution?.['window'])?.['selectedCommitCount'] ?? null,
    effective: asRecord(evolution?.['denominators'])?.['effectiveProductionCommitCount'] ?? null,
    weighted: asRecord(range?.['propagation'])?.['normalizedWeightedPropagationCost'] ?? null,
  })
}
