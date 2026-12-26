import { libraryArchitectureEvidence, observationGraph } from './architecture-library.js'
import { observationBatchOf } from '../domain/architecture-observations.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ForgeLoopConfig } from '../config.js'
import { parseJsonObject } from '../domain/json.js'
import { architectureCommitOf, architectureCommitSha } from '../records/architecture-metrics.js'
import type { Repository } from '../records/repository.js'
import { redactText } from './log.js'
import { fail, ok, type OperationResult } from './operation-result.js'
import { headCommit, runCommand } from './workspace.js'

const evaluatorPath = fileURLToPath(
  new URL('../../lib/cli/architecture-evaluator.js', import.meta.url),
)
const p1Path = fileURLToPath(new URL('../../lib/cli/architecture-p1.js', import.meta.url))
const underway = new WeakSet<Repository>()

export async function evaluateArchitecture(
  repo: Repository,
  config: Pick<ForgeLoopConfig, 'project' | 'projectPath' | 'recordsRoot'>,
  commit: string,
): Promise<OperationResult> {
  if (!architectureCommitSha(commit)) return fail('bad_request', '需要完整的 Git 提交 SHA')
  if (underway.has(repo)) return fail('busy', '本项目正在评估架构度量')
  underway.add(repo)
  try {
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
      30_000,
    )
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
          '--library-root',
          config.recordsRoot,
        ],
        config.projectPath,
        900_000,
      )
      if (collected.code !== 0)
        return fail(
          'evaluation_failed',
          redactText(collected.stderr.trim()).slice(-600) || 'P1 评估未完成',
        )
      repo.architectureP1.publishStaged(path, config.project, commit, () =>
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
        ),
      )
      return ok('已评估架构度量', { commit })
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  } finally {
    underway.delete(repo)
  }
}
