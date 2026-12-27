import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ForgeLoopConfig } from '../config.js'
import { errorMessage } from '../domain/errors.js'
import {
  architectureCommitSha,
  ARCHITECTURE_HISTORY_LIMIT,
} from '../records/architecture-metrics.js'
import {
  architectureSyncStatus,
  claimArchitectureWrite,
  queueArchitectureSync,
  libraryStamp,
  invalidWindowCommits,
  missingMainline,
  mainlineOrderMatches,
  type MainlinePoint,
  type ArchitectureSyncStatus,
} from '../records/architecture-mainline.js'
import type { Repository } from '../records/repository.js'
import { redactText } from './log.js'
import { runCommand } from './workspace.js'

export type MainlineConfig = Pick<ForgeLoopConfig, 'project' | 'projectPath' | 'recordsRoot'>
export const scanPath = fileURLToPath(
  new URL('../../lib/cli/architecture-evaluator.js', import.meta.url),
)
export const historyPath = fileURLToPath(
  new URL('../../lib/cli/architecture-p1.js', import.meta.url),
)
const workerPath = fileURLToPath(new URL('../../lib/cli/architecture-sync.js', import.meta.url))
const minute = 60000
const windowAuditIntervalMs = 86_400_000
const ref = 'refs/heads/main'

function hash(input: string) {
  return createHash('sha256').update(input).digest('hex')
}

async function methodKey() {
  const digest = createHash('sha256').update(process.versions.node)
  for (const file of [scanPath, historyPath]) digest.update(await readFile(file))
  return digest.digest('hex')
}

export async function currentMainline(root: string) {
  const result = await runCommand(
    'git',
    ['--no-replace-objects', 'rev-parse', '--verify', '--quiet', ref],
    root,
    5000,
  )
  if (result.code === 1) return undefined
  const head = result.stdout.trim()
  if (result.code !== 0 || !architectureCommitSha(head)) throw new Error('无法读取主线提交')
  return head
}

export async function mainlineInputs(repo: Repository, config: MainlineConfig, head: string) {
  const { projectPath, project } = config
  if (!architectureCommitSha(head)) throw new Error('主线提交身份无效')
  const git = (args: string[]) =>
    runCommand('git', ['--no-replace-objects', ...args], projectPath, 10000)
  const [policy, chain, method] = await Promise.all([
    git(['show', head + ':contracts/architecture.json']),
    git([
      'log',
      '--first-parent',
      '-n',
      String(ARCHITECTURE_HISTORY_LIMIT),
      '--format=%H%x09%cI%x09%P',
      head,
      '--',
    ]),
    methodKey(),
  ])
  if (policy.code !== 0 || chain.code !== 0) throw new Error('无法读取主线架构契约或第一父链')
  const policyHash = hash(policy.stdout)
  const scope = hash(JSON.stringify([project, projectPath, method, policyHash]))
  const library = libraryStamp(repo.architectureP1.db, project)
  const points = chain.stdout
    .trimEnd()
    .split('\n')
    .reverse()
    .map((line): MainlinePoint => {
      const [sha, at, parents] = line.split('\t')
      const parent = parents?.split(' ')[0] ?? ''
      if (
        !architectureCommitSha(sha) ||
        at === undefined ||
        !Number.isFinite(Date.parse(at)) ||
        (parent.length !== 0 && !architectureCommitSha(parent))
      )
        throw new Error('主线提交信息不完整')
      return { sha, parent: parent || null, at, key: hash(scope + library.at(at)) }
    })
  if (
    points.at(-1)?.sha !== head ||
    points.some((item, i) => i > 0 && item.parent !== points[i - 1]?.sha)
  )
    throw new Error('主线提交不连续')
  return { points, head, policyHash, library: library.all }
}

export type MainlineInputs = Awaited<ReturnType<typeof mainlineInputs>>
export function neededPoints(
  repo: Repository,
  project: string,
  target: MainlineInputs,
  auditWindows = false,
) {
  const db = repo.architectureP1.db
  const gaps = new Set(missingMainline(db, project, target.points).map(({ sha }) => sha))
  if (auditWindows) {
    for (const sha of invalidWindowCommits(
      db,
      project,
      target.points.map((point) => point.sha),
    )) {
      gaps.add(sha)
    }
  }
  const ordered = mainlineOrderMatches(db, project, target.points)
  const receipt = db
    .prepare(
      "SELECT json_extract(payload_json,'$.syncLibrary') AS stamp FROM architecture_p1_snapshots WHERE project=? AND commit_sha=? AND json_valid(payload_json)",
    )
    .get(project, target.head)
  if (!ordered || receipt?.['stamp'] !== target.library) gaps.add(target.head)
  return target.points.filter(({ sha }) => gaps.has(sha))
}

export function windowAuditBaseAt(status: ArchitectureSyncStatus | undefined): string | undefined {
  return (
    status?.windowAuditBaseAt ??
    status?.lastSuccessAt ??
    (status?.state === 'ready' ? status.updatedAt : undefined)
  )
}

function windowAuditDue(status: ArchitectureSyncStatus | undefined, now: number): boolean {
  if (status?.auditWindows === true) return true
  const baseline = windowAuditBaseAt(status)
  if (baseline === undefined) return false
  const at = Date.parse(baseline)
  return !Number.isFinite(at) || now - at >= windowAuditIntervalMs
}

function syncProgress(
  previous: ArchitectureSyncStatus | undefined,
  head: string,
  now: number,
  progress: { readonly total: number; readonly complete: number } = { total: 0, complete: 0 },
): Omit<ArchitectureSyncStatus, 'state'> {
  const auditWindows = windowAuditDue(previous, now)
  const auditBase = windowAuditBaseAt(previous)
  return {
    head,
    ...progress,
    complete: auditWindows ? 0 : progress.complete,
    updatedAt: new Date(now).toISOString(),
    ...(previous?.lastSuccessAt !== undefined ? { lastSuccessAt: previous.lastSuccessAt } : {}),
    ...(auditBase === undefined ? {} : { windowAuditBaseAt: auditBase }),
    ...(auditWindows ? { auditWindows: true } : {}),
  }
}

export function failureStatus(
  status: ArchitectureSyncStatus,
  error: unknown,
): ArchitectureSyncStatus {
  const now = Date.now()
  const attempts = (status.attempts ?? 0) + 1
  return {
    ...status,
    state: 'failed',
    attempts,
    error: redactText(errorMessage(error)).slice(0, 380),
    updatedAt: new Date(now).toISOString(),
    nextAt: new Date(now + minute * Math.min(60, 2 ** (attempts - 1))).toISOString(),
    ...(status.startedAt !== undefined
      ? { elapsedMs: Math.max(0, now - Date.parse(status.startedAt)) }
      : {}),
  }
}

export function architectureWriter(repo: Repository, project: string) {
  const token = claimArchitectureWrite(repo.architectureP1.db, project)
  if (!token) return undefined
  const timer = setInterval(() => {
    try {
      token.renew()
    } catch {
      clearInterval(timer)
    }
  }, 30000)
  timer.unref()
  return {
    guard: token.guard,
    release() {
      clearInterval(timer)
      token.release()
    },
  }
}

export class MainlineMonitor {
  private readonly repo: Repository
  private readonly config: MainlineConfig
  private readonly controller = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private active: Promise<void> | undefined
  private checkedKey = ''
  private checkedAt = 0

  constructor(repo: Repository, config: MainlineConfig) {
    this.repo = repo
    this.config = config
  }
  start() {
    if (this.timer || this.controller.signal.aborted) return this
    this.timer = setInterval(() => void this.check().catch(() => undefined), 30000)
    this.timer.unref()
    void this.check().catch(() => undefined)
    return this
  }
  async stop() {
    this.controller.abort()
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    await this.active?.catch(() => undefined)
  }
  check(now = Date.now()) {
    if (this.controller.signal.aborted) return Promise.resolve()
    this.active ??= this.poll(now).finally(() => {
      this.active = undefined
    })
    return this.active
  }

  private skip(
    previous: ArchitectureSyncStatus | undefined,
    head: string,
    key: string,
    now: number,
  ) {
    if (previous?.head !== head) return false
    if (previous.nextAt !== undefined && Date.parse(previous.nextAt) > now) return true
    return (
      previous.state === 'ready' &&
      key === this.checkedKey &&
      now - this.checkedAt < windowAuditIntervalMs &&
      !windowAuditDue(previous, now)
    )
  }

  private async runWorker(head: string, previous: ArchitectureSyncStatus) {
    const { project, projectPath, recordsRoot } = this.config
    const result = await runCommand(
      process.execPath,
      [workerPath, project, recordsRoot, head],
      projectPath,
      { timeoutMs: 30 * minute, signal: this.controller.signal },
    )
    if (this.controller.signal.aborted) return false
    const recorded = architectureSyncStatus(this.repo.architectureP1.db, project)
    if (result.code === 0 && recorded?.state === 'ready' && recorded.head === head) return true
    if (
      recorded?.state === 'failed' &&
      recorded.head === head &&
      recorded.updatedAt !== previous.updatedAt
    )
      return false
    throw new Error(result.stderr.trim() || '后台架构采集未完成')
  }

  private async reconcile(previous: ArchitectureSyncStatus | undefined, head: string, now: number) {
    const { project } = this.config
    const db = this.repo.architectureP1.db
    const input = await mainlineInputs(this.repo, this.config, head)
    this.controller.signal.throwIfAborted()
    const gaps = neededPoints(this.repo, project, input)
    const total = input.points.length
    const basic = syncProgress(previous, head, now, { total, complete: total - gaps.length })
    const auditWindows = basic.auditWindows === true
    const same = previous?.head === head
    if (!gaps.length && !auditWindows) {
      if (previous?.state !== 'ready' || !same)
        queueArchitectureSync(db, project, { ...basic, state: 'ready' })
      return true
    }
    if (!same || previous.state === 'ready') {
      queueArchitectureSync(db, project, {
        ...basic,
        state: 'queued',
        nextAt: new Date(now + minute).toISOString(),
      })
      return false
    }
    if (auditWindows && previous.auditWindows !== true) {
      const auditing = { ...previous, complete: 0, auditWindows: true } as const
      if (!queueArchitectureSync(db, project, auditing)) return false
      return this.runWorker(head, auditing)
    }
    return this.runWorker(head, previous)
  }

  private async poll(now: number) {
    const { project, projectPath } = this.config
    if (!existsSync(join(projectPath, '.git'))) return
    const db = this.repo.architectureP1.db
    const previous = architectureSyncStatus(db, project)
    let status = previous
    try {
      const head = await currentMainline(projectPath)
      if (head === undefined) return
      this.controller.signal.throwIfAborted()
      const key = head + libraryStamp(db, project).all
      if (this.skip(previous, head, key, now)) return
      if (previous?.head !== head)
        status = { ...syncProgress(previous, head, now), state: 'queued' }
      const contract = await runCommand(
        'git',
        ['--no-replace-objects', 'ls-tree', head, '--', 'contracts/architecture.json'],
        projectPath,
        5000,
      )
      if (contract.code !== 0) throw new Error('无法读取主线契约')
      if (!contract.stdout.trim() && !previous) return
      if (await this.reconcile(previous, head, now)) {
        this.checkedKey = key
        this.checkedAt = now
      }
    } catch (error) {
      if (!this.controller.signal.aborted && status)
        queueArchitectureSync(db, project, failureStatus(status, error))
    }
  }
}
