import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { ForgeLoopConfig } from '../config.js'
import { parseJsonObject, asRecord } from '../domain/json.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import { hasExecutionBaseline, recordExecutionBaseline } from '../records/architecture-delivery.js'
import type { Repository } from '../records/repository.js'
import { runCommand } from './workspace.js'

interface CaptureInput {
  readonly repo: Partial<Pick<Repository, 'architectureObservations'>>
  readonly config: Pick<ForgeLoopConfig, 'project' | 'projectPath' | 'architectureGovernance'>
  readonly reqId: string
  readonly requirementVersion: number
  readonly planVersion: number
  readonly workspace: string
  readonly baselineCommit: string
  readonly snapshotCommit: string
  readonly now: () => string
  readonly signal: AbortSignal
}

const evaluator = fileURLToPath(new URL('../../lib/cli/architecture-evaluator.js', import.meta.url))

async function gitValue(root: string, revision: string, signal: AbortSignal) {
  const result = await runCommand(
    'git',
    ['--no-replace-objects', 'rev-parse', '--verify', revision],
    root,
    { signal, timeoutMs: 5000 },
  )
  const oid = result.stdout.trim()
  return result.code === 0 && architectureCommitSha(oid) ? oid : null
}

async function collect(input: CaptureInput) {
  const { snapshotCommit, baselineCommit, workspace, signal, config } = input
  if (!architectureCommitSha(snapshotCommit) || !architectureCommitSha(baselineCommit))
    return { reason: 'invalid-baseline-identity' }
  const [baselineTree, snapshotTree, policyBlob] = await Promise.all([
    gitValue(config.projectPath, baselineCommit + '^{tree}', signal),
    gitValue(workspace, snapshotCommit + '^{tree}', signal),
    gitValue(workspace, snapshotCommit + ':contracts/architecture.json', signal),
  ])
  const trees = { baselineTree, snapshotTree }
  if (baselineTree === null || snapshotTree === null)
    return { ...trees, reason: 'missing-git-tree' }
  if (policyBlob === null) return { ...trees, reason: 'missing-architecture-policy' }
  const policy = await runCommand(
    'git',
    ['--no-replace-objects', 'cat-file', 'blob', policyBlob],
    workspace,
    { signal, timeoutMs: 5000 },
  )
  if (policy.code !== 0) return { ...trees, reason: 'unreadable-policy' }
  const policySha256 = createHash('sha256').update(policy.stdout).digest('hex')
  const identities = { ...trees, policySha256 }
  const run = await runCommand(
    process.execPath,
    [evaluator, '--commit', snapshotCommit],
    workspace,
    { signal, timeoutMs: 30000 },
  )
  if (run.code !== 0) return { ...identities, reason: 'evaluator-unavailable' }
  return verifiedGraph(input, parseJsonObject(run.stdout), identities)
}

function verifiedGraph(
  input: CaptureInput,
  result: Record<string, unknown>,
  identities: { baselineTree: string | null; snapshotTree: string | null; policySha256: string },
) {
  const { snapshotCommit, config } = input
  const { policySha256 } = identities
  if (result['commit'] !== snapshotCommit || result['policySha256'] !== policySha256)
    return { ...identities, reason: 'snapshot-or-policy-mismatch' }
  const governance = config.architectureGovernance
  if (
    governance &&
    (governance.policySha256 !== policySha256 ||
      governance.checkerSha256 !== result['checkerSha256'])
  )
    return { ...identities, reason: 'governance-mismatch' }
  const graph = result['libraryGraph']
  const observations = asRecord(result['observations'])
  if (!Array.isArray(graph) || observations?.['scan-coverage'] !== 1)
    return { ...identities, reason: 'incomplete-graph' }
  return {
    ...identities,
    checkerSha256: result['checkerSha256'],
    measurementSha256: result['measurementSha256'],
    graph,
  }
}

export async function captureExecutionBaseline(input: CaptureInput): Promise<void> {
  const { config, reqId, requirementVersion, planVersion, baselineCommit, snapshotCommit, signal } =
    input
  if (signal.aborted) return
  const key = {
    project: config.project,
    reqId,
    requirementVersion,
    planVersion,
    baselineCommit,
    snapshotCommit,
  }
  const db = input.repo.architectureObservations?.db
  if (db === undefined) return
  if (hasExecutionBaseline(db, key)) return
  const observation = await collect(input).catch(() => ({ reason: 'baseline-collection-failed' }))
  if (!input.signal.aborted) recordExecutionBaseline(db, key, input.now(), observation)
}
