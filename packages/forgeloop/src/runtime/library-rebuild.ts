import { createHash, randomUUID } from 'node:crypto'
import { bestEffort } from './best-effort.js'
import {
  existsSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { projectDir, sessionsDir, type ForgeLoopConfig } from '../config.js'
import { parseLibraryEntry, renderLibraryIndex } from '../domain/library.js'
import { AGENT_PRODUCT } from '../domain/agents.js'
import { errorMessage } from '../domain/errors.js'
import {
  candidateFingerprint,
  renderCandidateEntry,
  parseRebuildOutput,
  planRebuild,
  mergeCandidateConflicts,
  summarizeRebuildPlan,
  validateCandidateEvidence,
  type RebuildCandidateConflict,
  type PreviousPublishedEntry,
  type RebuildCandidate,
  type RebuildEntrySnapshot,
  type RebuildPlan,
  type RebuildReviewSummary,
  type RejectedCandidate,
} from '../domain/library-rebuild.js'
import {
  mergeTaxonomyNodes,
  type LibraryTaxonomy,
  type TaxonomyAssignment,
  type TaxonomyNode,
} from '../domain/library-taxonomy.js'
import { applicableLibraryEntries, loadTaxonomy, saveTaxonomy } from './library-taxonomy.js'
import {
  compareToLibrary,
  groupMaterialsByDomain,
  planDomainBatches,
} from '../domain/library-coverage.js'
import { unclassifiedEntryIds } from '../domain/library-taxonomy.js'
import { RebuildError, RebuildToolCallError } from '../domain/library-rebuild.js'
import { asRecord } from '../domain/json.js'
import {
  loadLibrary,
  loadLibraryBaseline,
  publishLibraryDocuments,
  type LibraryBaseline,
  type LibraryDocumentChange,
  type LoadedLibrary,
  type LoadedLibraryEntry,
} from './library-docs.js'
import { publishLibraryEntry, type PublishResult } from './library-storage.js'
import {
  collectRebuildMaterials,
  redactSecrets,
  type RebuildMaterial,
  type RebuildMaterials,
} from './library-extract.js'
import { libraryRebuildPrompt } from './prompts.js'
import type { AgentRunRequest, AgentRunResult } from './agent-runner.js'
import { parseSourceSessionId } from './parent-session.js'
import type {
  LibraryRebuildRun,
  LibraryRebuildStore,
  LibraryProposal,
  ProposalKey,
} from '../records/library-rebuild-store.js'
import type { LibraryStore, LibrarySyncEntry } from '../records/library-store.js'

export const REBUILD_MATERIALS_PER_BATCH = 16
export const REBUILD_MAX_BATCHES = 12

export interface LibraryRebuildRunner {
  run(request: AgentRunRequest): Promise<AgentRunResult>
}

export interface LibraryRebuildDeps {
  readonly config: ForgeLoopConfig
  readonly store: LibraryRebuildStore
  readonly runner: LibraryRebuildRunner
  readonly now?: () => string
  readonly load?: (projectPath: string) => LoadedLibrary
  readonly baseline?: (projectPath: string) => LibraryBaseline
  readonly publishVersion?: (input: PublishRequest) => PublishResult
  readonly collect?: (projectPath: string) => RebuildMaterials
  readonly sync?: (entries: readonly LibrarySyncEntry[], now: string) => void
}

export interface PublishRequest {
  readonly id: string
  readonly body: string
  readonly sourcePath: string
  readonly changeReason: string
  readonly changedBy: string
  readonly now: string
  readonly expectedSha?: string | undefined
  readonly expectedVersion?: number | undefined
  readonly triggerReq?: string
  readonly afterWrite?: () => void
}

export interface LibraryRebuildStartResult {
  readonly runId: string
  readonly status: LibraryRebuildRun
}

export interface RebuildBatchLogEntry {
  readonly index: number
  readonly domain: string
  readonly materials: number
  readonly candidates: number
  readonly status: 'ok' | 'failed'
  readonly durationMs: number
  readonly reusedOutput?: boolean
  readonly reused?: boolean
  readonly error: string
}

interface BatchResult {
  readonly candidates: readonly RebuildCandidate[]
  readonly nodes: readonly TaxonomyNode[]
  readonly error: string
  readonly rejected: readonly RejectedCandidate[]
  readonly unverifiedDispatch?: boolean
  readonly reusedOutput?: boolean
}

function checkBatchEvidence(result: BatchResult, batch: readonly RebuildMaterial[]) {
  const valid: RebuildCandidate[] = []
  const invalid: Array<{ candidate: RebuildCandidate; reasons: string[] }> = []
  for (const candidate of result.candidates) {
    const check = validateCandidateEvidence(candidate, batch)
    if (check.ok) valid.push(candidate)
    else invalid.push({ candidate, reasons: [...check.reasons] })
  }
  const rejection = result.rejected[0]?.reason ?? invalid[0]?.reasons[0] ?? ''
  const error = result.error || (valid.length === 0 ? rejection : '')
  const complete = !result.error && result.rejected.length === 0 && invalid.length === 0
  return { valid, invalid, error, complete }
}

export interface LibraryConfirmResult {
  readonly confirmed: readonly string[]
  readonly skipped: ReadonlyArray<{ readonly id: string; readonly reason: string }>
}

export interface LibraryRebuildRepo {
  readonly libraryRebuildStore: LibraryRebuildStore
  readonly libraryStore?: LibraryStore | undefined
  syncLibrary(entries: readonly LibrarySyncEntry[], now: string): void
}

export function createLibraryRebuild(
  config: ForgeLoopConfig,
  repo: LibraryRebuildRepo,
  runner: LibraryRebuildRunner,
): LibraryRebuildService {
  const library = repo.libraryStore
  return new LibraryRebuildService({
    config,
    store: repo.libraryRebuildStore,
    runner,
    ...(library === undefined
      ? {}
      : {
          baseline: (projectPath: string) =>
            loadLibraryBaseline({ recordsRoot: config.recordsRoot, projectPath, library }),
          publishVersion: (input: PublishRequest) => {
            if (parseLibraryEntry(input.body, input.sourcePath).id !== input.id)
              return { ok: false, reason: '条目身份不一致' }
            return publishLibraryEntry({
              recordsRoot: config.recordsRoot,
              repo: { libraryStore: library },
              body: input.body,
              ...(input.afterWrite ? { afterWrite: input.afterWrite } : {}),
              sourcePath: input.sourcePath,
              expected:
                input.expectedSha !== undefined
                  ? { version: input.expectedVersion ?? 1, sha256: input.expectedSha }
                  : null,
              changeReason: input.changeReason,
              changedBy: input.changedBy,
              now: input.now,
              ...(input.triggerReq === undefined ? {} : { triggerReq: input.triggerReq }),
            })
          },
        }),
    sync: (entries, now) => {
      repo.syncLibrary(entries, now)
    },
  })
}

interface PublishedEntry {
  readonly id: string
  readonly sha256: string
  readonly fingerprint: string
}

interface Recovery {
  completedEvidence: string[]
  responses: Record<string, string>
  pending: string
}

export function isEvidenceList(raw: unknown): raw is string[] {
  return (
    Array.isArray(raw) &&
    raw.every((item) => typeof item === 'string' && /^EV-[a-f0-9]{12}$/.test(item))
  )
}

function reportRecovery(run: LibraryRebuildRun): Recovery {
  const saved = asRecord(JSON.parse(readFileSync(join(run.reportPath, 'run.json'), 'utf8')))
  if (!Array.isArray(saved?.['completedEvidence'])) throw new RebuildError('重建报告没有续跑记录')
  if (saved['runId'] !== run.runId || saved['project'] !== run.project)
    throw new RebuildError('重建报告与本项目运行不匹配')
  if (!isEvidenceList(saved['completedEvidence']))
    throw new RebuildError('重建报告的证据编号无效，请先核对')
  return {
    completedEvidence: saved['completedEvidence'],
    responses: {},
    pending: '',
  }
}

function savedRecovery(store: LibraryRebuildStore, run: LibraryRebuildRun): Recovery {
  if (run.reportPath) return reportRecovery(run)
  if (run.published !== 0 || run.publishedJson !== '[]')
    throw new RebuildError('该运行已进入发布，待核对')
  const raw = store.checkpoint(run.project, run.runId)
  const state = raw ? asRecord(JSON.parse(raw)) : null
  const responses = asRecord(state?.['responses'])
  if (
    !state ||
    state['pending'] !== '' ||
    !responses ||
    !isEvidenceList(state['completedEvidence'])
  )
    throw new RebuildError('重建缺少完整的批次结果，请先核对原运行')
  const verified: Record<string, string> = {}
  for (const [key, value] of Object.entries(responses)) {
    if (!/^[a-f0-9]{64}$/.test(key) || typeof value !== 'string')
      throw new RebuildError('批次结果损坏，请先核对原运行')
    verified[key] = value
  }
  return {
    completedEvidence: state['completedEvidence'],
    responses: verified,
    pending: '',
  }
}

function recoveryPlan(config: ForgeLoopConfig, run: LibraryRebuildRun) {
  if (run.project !== config.project || run.status !== 'failed')
    throw new RebuildError('重建记录与本项目运行不匹配')
  if (!/^lrb-\d{14}-[a-f0-9]{8}$/u.test(run.runId)) throw new RebuildError('运行身份待核对')
  const path = join(projectDir(config), 'library-rebuild', run.runId, 'batch-plan.json')
  if (!existsSync(path)) throw new RebuildError('缺少该运行的批次回执，待核对')
  if (
    run.published !== 0 ||
    run.publishedJson !== '[]' ||
    existsSync(join(dirname(path), 'publication-issued'))
  ) {
    throw new RebuildError('该运行已进入发布，需按已写入回执逐项待核对')
  }
  if (!hostReleased(run.pid)) throw new RebuildError('原宿主仍在运行或存活状态不明，待核对')
  const raw = parseReceiptRecord(readFileSync(path, 'utf8'))
  const completed = savedEvidence(raw, run)
  return { path, completed, batches: raw?.['batches'] }
}
export function hasRebuildCheckpoint(
  store: LibraryRebuildStore,
  run: LibraryRebuildRun,
  config: ForgeLoopConfig,
): boolean {
  try {
    if (store.checkpoint(run.project, run.runId)) {
      savedRecovery(store, run)
      return run.published === 0 && run.publishedJson === '[]'
    }
    const { path, batches } = recoveryPlan(config, run)
    if (
      !Array.isArray(batches) ||
      batches.length > REBUILD_MAX_BATCHES ||
      batches.length < run.batchesDone
    )
      return false
    verifyBatchReceipts(dirname(path), batches.length, run.batchesDone)
    return true
  } catch {
    return false
  }
}

function batchProblems(log: readonly RebuildBatchLogEntry[], discarded: number) {
  const first = log.find((entry) => entry.status === 'failed')?.error ?? ''
  const failure =
    first && log.every((batch) => batch.status === 'failed')
      ? `全部 ${log.length} 个批次失败。首个错误：${first}`
      : ''
  return { failure, batchIssue: first || (discarded ? `已拒绝 ${discarded} 条格式错误的候选` : '') }
}

export class LibraryRebuildService {
  private active: { runId: string; controller: AbortController } | undefined
  private completion: Promise<void> | undefined
  private readonly now: () => string

  constructor(private readonly deps: LibraryRebuildDeps) {
    this.now = deps.now ?? (() => new Date().toISOString())
    bestEffort(() =>
      this.deps.store.markInterrupted(this.deps.config.project, process.pid, this.now()),
    )
  }

  start(input: {
    readonly by: string
    readonly source: string
    readonly resumeFrom?: string | undefined
  }): Promise<LibraryRebuildStartResult> {
    try {
      if (this.active) throw new RebuildError('已有重建在运行；请等待完成或先取消')
      const prior =
        input.resumeFrom === undefined || input.resumeFrom === ''
          ? null
          : this.status(input.resumeFrom)
      const retry =
        prior?.status === 'failed' &&
        this.deps.publishVersion &&
        !this.deps.store.checkpoint(prior.project, prior.runId)
          ? prior
          : undefined
      const recovery = retry
        ? { completedEvidence: [...this.initialEvidence(retry)], responses: {}, pending: '' }
        : this.resumeEvidence(input.resumeFrom)
      const record =
        retry ??
        emptyRun({
          runId: `lrb-${stamp(this.now())}-${randomUUID().slice(0, 8)}`,
          project: this.deps.config.project,
          startedAt: this.now(),
          requestedBy: input.by,
          source: input.source,
        })
      const runId = record.runId
      if (retry) this.deps.store.claimRecovery(retry, process.pid)
      else this.deps.store.save(record)
      const controller = new AbortController()
      this.active = { runId, controller }
      this.completion = this.execute(record, controller, recovery)
        .catch((error: unknown) => {
          this.fail(runId, error)
        })
        .finally(() => {
          if (this.active?.runId === runId) this.active = undefined
        })
      void this.completion
      return Promise.resolve({ runId, status: this.deps.store.get(runId) ?? record })
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(errorMessage(error)))
    }
  }

  private initialEvidence(run: LibraryRebuildRun): Set<string> {
    const { path, completed } = recoveryPlan(this.deps.config, run)
    const snapshot = JSON.stringify(run)
    const history = join(dirname(path), `interrupted-${sha256Of(snapshot)}.json`)
    if (existsSync(history)) {
      if (readFileSync(history, 'utf8') !== snapshot)
        throw new RebuildError('原中断记录摘要不符，待核对')
    } else {
      writeCheckpoint(history, snapshot)
    }
    return completed
  }

  private resumeEvidence(runId: string | undefined): Recovery {
    if (runId === undefined || runId === '')
      return { completedEvidence: [], responses: {}, pending: '' }
    const run = this.deps.store.get(runId)
    if (
      run?.project !== this.deps.config.project ||
      (run.status !== 'done' && run.status !== 'failed')
    ) {
      throw new RebuildError('续跑需要本项目已结束的重建记录')
    }
    return savedRecovery(this.deps.store, run)
  }

  status(runId?: string): LibraryRebuildRun | null {
    if (runId !== undefined && runId !== '') {
      const run = this.deps.store.get(runId)
      return run?.project === this.deps.config.project ? run : null
    }
    if (this.active) return this.deps.store.get(this.active.runId)
    return this.deps.store.latest(this.deps.config.project)
  }

  cancel(runId: string): boolean {
    if (!this.active || this.active.runId !== runId) return false
    this.active.controller.abort()
    return true
  }

  pendingProposals(): Array<LibraryProposal & { beforeBody: string }> {
    const rows = this.deps.store.pendingProposals(this.deps.config.project)
    if (rows.length === 0) return []
    const baseline = this.baselineOf(this.deps.config.projectPath)
    const byId = new Map(baseline.entries.map((item) => [item.entry.id, item]))
    return rows.flatMap((row) => {
      const item = byId.get(row.entryId)
      if (!item || item.sha256 !== row.baseSha256 || row.digest !== proposalDigest(row)) return []
      return [{ ...row, beforeBody: item.entry.body }]
    })
  }

  confirmProposal(key: ProposalKey, source: string): LibraryConfirmResult {
    if (
      !/^owner-confirm:web-decision:[^:\s]+$/u.test(source) ||
      source.endsWith(':unknown-session')
    )
      throw new RebuildError('提案确认缺少所有者会话')
    const { project, projectPath } = this.deps.config
    const proposal = this.deps.store.proposal(project, key)
    if (!proposal || proposal.digest !== proposalDigest(proposal))
      throw new RebuildError('提案不存在或内容已变化')
    if (proposal.confirmedAt) return { confirmed: [], skipped: [] }
    const baseline = this.baselineOf(projectPath)
    const item = baseline.entries.find(({ entry }) => entry.id === proposal.entryId)
    const row = baseline.metadata.find((entry) => entry.id === proposal.entryId)
    if (
      !item ||
      item.sha256 !== proposal.baseSha256 ||
      (item.entry.entryVersion ?? 1) !== proposal.baseVersion
    )
      throw new RebuildError('提案的基线版本或摘要已变化，请重新核对')
    checkProposalSources(projectPath, proposal.sourceJson)
    const now = this.now()
    const body = headerConfirmed(proposal.draftBody, source, now.slice(0, 10))
    if (body === undefined || !this.deps.publishVersion)
      throw new RebuildError('提案正文或版本存储不可用')
    const result = this.deps.publishVersion({
      id: proposal.entryId,
      body,
      sourcePath: item.entry.path,
      changeReason: `确认重建提案 ${proposal.runId}：${proposal.reason}`,
      changedBy: source,
      now,
      expectedSha: row?.sha256,
      expectedVersion: row?.entryVersion,
      afterWrite: () => this.deps.store.recordConfirmation(project, key, source, now),
    })
    if (!result.ok) throw new RebuildError(result.reason)
    return { confirmed: [proposal.entryId], skipped: [] }
  }

  confirm(runId: string | undefined, source: string): LibraryConfirmResult {
    const run =
      runId !== undefined && runId !== ''
        ? this.deps.store.get(runId)
        : this.deps.store.latestDone(this.deps.config.project)
    if (!run || run.project !== this.deps.config.project)
      throw new RebuildError('没有可确认的重建运行')
    if (run.status !== 'done') throw new RebuildError('该重建尚未完成，不能确认草稿')
    const published = publishedEntries(run.publishedJson)
    const baseline = this.baselineOf(this.deps.config.projectPath)
    const byId = new Map(baseline.entries.map((item) => [item.entry.id, item]))
    const planned: Array<{ id: string; change: LibraryDocumentChange }> = []
    const confirmed: string[] = []
    const skipped: Array<{ id: string; reason: string }> = []
    const today = this.now().slice(0, 10)
    for (const item of published) {
      const found = byId.get(item.id)
      if (!found) {
        skipped.push({ id: item.id, reason: '条目不存在' })
        continue
      }
      const entry = found.entry
      if (this.deps.publishVersion) {
        const result = this.confirmVersion({
          found,
          expectedSha: item.sha256,
          source,
          today,
          runId: run.runId,
          publish: this.deps.publishVersion,
        })
        if (result.ok) confirmed.push(item.id)
        else if (result.reason) skipped.push({ id: item.id, reason: result.reason })
        continue
      }
      const outcome = confirmOne({
        entry,
        projectPath: this.deps.config.projectPath,
        source,
        today,
        expectedSha: item.sha256,
      })
      if (outcome.change) planned.push({ id: item.id, change: outcome.change })
      else if (outcome.reason) skipped.push({ id: item.id, reason: outcome.reason })
    }
    if (planned.length) {
      try {
        publishLibraryDocuments(
          this.deps.config.projectPath,
          planned.map(({ change }) => change),
          (library) => this.deps.sync?.(library.entries, this.now()),
        )
      } catch (error) {
        const reason = `写入失败：${errorMessage(error)}`
        return {
          confirmed: [],
          skipped: [...skipped, ...planned.map(({ id }) => ({ id, reason }))],
        }
      }
    }
    return { confirmed: [...confirmed, ...planned.map(({ id }) => id)], skipped }
  }

  private confirmVersion(input: {
    found: LoadedLibraryEntry
    expectedSha: string
    source: string
    today: string
    runId: string
    publish: (input: PublishRequest) => PublishResult
  }): PublishResult {
    const { found, expectedSha, source, today, runId, publish } = input
    const { entry, content, sha256 } = found
    if (entry.status === 'confirmed') return { ok: false, reason: '' }
    if (entry.status !== 'draft' || entry.source !== `library-rebuild:${runId}#${entry.id}`) {
      return { ok: false, reason: '不是本次运行的重建草稿' }
    }
    if (!expectedSha || sha256 !== expectedSha)
      return { ok: false, reason: '草稿摘要已变化，需重新核对后再确认' }
    const updated = headerConfirmed(content, source, today)
    if (updated === undefined) return { ok: false, reason: '无法识别条目头' }
    return publish({
      id: entry.id,
      body: updated,
      sourcePath: entry.path,
      changeReason: '所有者确认重建草案',
      changedBy: source,
      now: this.now(),
      expectedSha,
      expectedVersion: entry.entryVersion,
    })
  }

  async whenIdle(): Promise<void> {
    await this.completion
  }

  private baselineOf(projectPath: string): LibraryBaseline {
    if (this.deps.baseline) return this.deps.baseline(projectPath)
    const loaded = (this.deps.load ?? loadLibrary)(projectPath)
    const entries = loaded.entries.map((item) => {
      const sha = sha256File(join(projectPath, item.entry.path))
      return sha === '' ? item : { ...item, sha256: sha }
    })
    return {
      entries,
      metadata: [],
      resolved: [],
      versions: [],
      issues: loaded.warnings.map((reason) => ({ id: '', kind: 'project-doc-unreadable', reason })),
      incomplete: loaded.warnings.length > 0,
      source: entries.length === 0 ? 'empty' : 'docs',
    }
  }

  private async execute(
    initial: LibraryRebuildRun,
    controller: AbortController,
    recovery: Recovery,
  ): Promise<void> {
    const completedEvidence = new Set(recovery.completedEvidence)
    const projectPath = this.deps.config.projectPath
    const runId = initial.runId
    this.patch(runId, { status: 'running', stage: 'collect' })

    const taxonomyErrors: string[] = []
    const taxonomy = this.readTaxonomy(taxonomyErrors)
    const baseline = this.baselineOf(projectPath)
    const existing = snapshots(baseline)
    const materials = await (this.deps.collect
      ? this.deps.collect(projectPath)
      : collectRebuildMaterials(projectPath, {
          recordsRoot: this.deps.config.recordsRoot,
          source: 'always',
          sourceHints: sourceHints(baseline, taxonomy),
        }))
    const remaining = materials.materials.filter(
      ({ evidenceId }) => !completedEvidence.has(evidenceId),
    )
    this.patch(runId, { materials: remaining.length, stage: 'synthesize' })
    const domainPlan = planDomainBatches(remaining, taxonomy.nodes, {
      perBatch: REBUILD_MATERIALS_PER_BATCH,
      maxBatches: REBUILD_MAX_BATCHES,
    })
    checkBatchPlan({
      dir: join(projectDir(this.deps.config), 'library-rebuild', runId),
      run: initial,
      completed: completedEvidence,
      batches: domainPlan.batches,
      existing,
      taxonomy,
      projectPath,
    })
    this.patch(runId, { batches: domainPlan.batches.length })
    const errors = [...materials.skipped, ...taxonomyErrors]
    const conflicts: RebuildCandidateConflict[] = []
    const sourceSessionId = parseSourceSessionId(initial.source)
    const {
      merged,
      invalid: invalidCandidates,
      nodes: proposedNodes,
      processedEvidence,
      failure,
      batchIssue,
    } = await this.synthesize({
      runId,
      recovery,
      parentSessionId: sourceSessionId === 'unknown-session' ? undefined : sourceSessionId,
      projectPath,
      batches: domainPlan.batches,
      libraryIndex: (domainId, batch) => baselineContext(baseline, taxonomy, domainId, batch),
      taxonomyText: taxonomyTextOf(taxonomy),
      controller,
      errors,
      conflicts,
    })
    try {
      controller.signal.throwIfAborted()
    } catch {
      this.cancelled(runId)
      return
    }

    const nodes = mergeRebuildNodes(taxonomy.nodes, proposedNodes, errors)
    const candidates = this.placeCandidates(merged, nodes, invalidCandidates)
    const comparison = this.compareBeforePublish({
      candidates,
      existing,
      taxonomy,
      entryIds: existing.map((item) => item.id),
      nodes,
      materials: materials.materials,
    })
    this.patch(runId, { candidates: candidates.length, stage: 'review' })
    const plan = planRebuild({
      candidates,
      existing,
      previous: this.previousPublished(existing),
      runId,
      updatedAt: this.now().slice(0, 10),
      conflicts,
    })
    const summary = summarizeRebuildPlan(plan)
    try {
      controller.signal.throwIfAborted()
    } catch {
      this.cancelled(runId)
      return
    }

    const { published, assignments, publishError, partial } = this.publishReviewed({
      runId,
      plan,
      baseline,
      errors,
      taxonomy,
      candidates,
      nodes,
      taxonomyErrors,
      failure,
    })
    const outcome = rebuildOutcome({
      batchIssue: partial || batchIssue,
      failure,
      publishError,
      indexError: taxonomyErrors[0],
      placementError:
        merged.size > candidates.length ? invalidCandidates.at(-1)?.reasons[0] : undefined,
      placed: candidates.length,
    })
    if (taxonomyErrors.length === 0) {
      for (const id of completedBatchEvidence({
        plan,
        published,
        invalidCandidates,
        conflicts,
        processedEvidence,
        proposalsSaved: this.deps.publishVersion !== undefined,
      }))
        completedEvidence.add(id)
    }
    const reportPath = this.writeReport({
      runId,
      outcome,
      baseline: baselineSummary(baseline),
      plan,
      summary,
      published,
      errors,
      materials,
      candidates,
      invalidCandidates,
      conflicts,
      taxonomy: { nodes, assignments },
      domains: {
        batches: domainPlan.batches.map((batch) => ({
          domainId: batch.domainId,
          materials: batch.materials.length,
        })),
        overBudget: domainPlan.overBudget,
        materials: comparison.materials,
        insufficient: comparison.insufficientDomains,
      },
      mergeSuggestions: comparison.mergeSuggestions,
      unclassifiedEntries: comparison.unclassifiedEntries,
      completedEvidence: materials.materials
        .filter(({ evidenceId }) => completedEvidence.has(evidenceId))
        .map(({ evidenceId }) => evidenceId),
      remainingMaterials: materials.materials.filter(
        ({ evidenceId }) => !completedEvidence.has(evidenceId),
      ).length,
    })
    this.patch(runId, {
      ...outcome,
      stage: 'done',
      conflicts: summary.conflicts,
      unresolved: summary.unresolved,
      finishedAt: this.now(),
      reportPath,
    })
  }

  private beginPublication(
    runId: string,
    plan: RebuildPlan,
    baseline: LibraryBaseline,
    mayWrite: boolean,
  ): void {
    if (mayWrite) {
      this.deps.store.saveCheckpoint(this.deps.config.project, runId, '')
      writeFileSync(
        join(projectDir(this.deps.config), 'library-rebuild', runId, 'publication-issued'),
        runId,
        { flag: 'wx', mode: 0o600 },
      )
    }
    this.patch(runId, { stage: 'publish' })
    if (this.deps.publishVersion)
      this.deps.store.saveProposals(
        this.deps.config.project,
        buildProposals(plan, baseline, runId, this.now().slice(0, 10)),
      )
  }

  private publishReviewed(input: {
    runId: string
    plan: RebuildPlan
    baseline: LibraryBaseline
    errors: string[]
    taxonomy: LibraryTaxonomy
    candidates: readonly RebuildCandidate[]
    nodes: readonly TaxonomyNode[]
    taxonomyErrors: string[]
    failure: string
  }) {
    const { runId, plan, baseline, errors, taxonomy, candidates, nodes, taxonomyErrors, failure } =
      input
    this.beginPublication(runId, plan, baseline, !failure || candidates.length > 0)
    const publishErrors: string[] = []
    const skipped: string[] = []
    const published = this.publish(plan, { errors: publishErrors, skipped }, runId, baseline)
    errors.push(...skipped)
    errors.push(...publishErrors)
    const publication = {
      published: published.length,
      drafts: published.length,
      publishedJson: JSON.stringify(published),
    }
    this.patch(runId, publication)
    const publishedIds = new Set(published.map(({ id }) => id))
    const assignments = mergeAssignments(
      taxonomy.assignments,
      candidates.filter(({ id }) => publishedIds.has(id)),
    )
    if (!failure && taxonomyErrors.length === 0) {
      this.saveTaxonomyIfNeeded(nodes, assignments, taxonomyErrors)
      errors.push(...taxonomyErrors)
    }
    return {
      published,
      assignments,
      publishError: published.length ? undefined : (publishErrors[0] ?? skipped[0]),
      partial: [...publishErrors, ...skipped].join('、'),
    }
  }

  private compareBeforePublish(input: {
    candidates: readonly RebuildCandidate[]
    existing: readonly RebuildEntrySnapshot[]
    taxonomy: LibraryTaxonomy
    entryIds: readonly string[]
    nodes: readonly TaxonomyNode[]
    materials: readonly RebuildMaterial[]
  }): {
    mergeSuggestions: Array<{ id: string; kind: string; matchedId: string; reason: string }>
    unclassifiedEntries: string[]
    insufficientDomains: string[]
    materials: Array<{ domainId: string; count: number }>
  } {
    const inventory = groupMaterialsByDomain(input.materials, input.nodes)
    return {
      mergeSuggestions: input.candidates
        .map((candidate) => ({ id: candidate.id, ...compareToLibrary(candidate, input.existing) }))
        .filter((item) => item.kind !== 'new'),
      unclassifiedEntries: unclassifiedEntryIds(input.taxonomy, input.entryIds),
      insufficientDomains: input.nodes
        .filter((node) => !inventory.groups.some((group) => group.domainId === node.id))
        .map((node) => node.id),
      materials: inventory.groups.map((group) => ({
        domainId: group.domainId,
        count: group.materials.length,
      })),
    }
  }

  private readTaxonomy(errors: string[]): LibraryTaxonomy {
    try {
      return loadTaxonomy(this.deps.config)
    } catch (error) {
      errors.push(`分类索引读取失败：${errorMessage(error)}`)
      return { nodes: [], assignments: [] }
    }
  }

  private placeCandidates(
    merged: ReadonlyMap<string, RebuildCandidate>,
    nodes: readonly TaxonomyNode[],
    invalid: Array<{ candidate: RebuildCandidate; reasons: string[] }>,
  ): RebuildCandidate[] {
    const nodeIds = new Set(nodes.map((node) => node.id))
    const candidates: RebuildCandidate[] = []
    for (const candidate of merged.values()) {
      const placement = candidate.placement
      if (placement && placement.domain !== 'unclassified') {
        if (!nodeIds.has(placement.domain)) {
          invalid.push({ candidate, reasons: [`归属节点 ${placement.domain} 不在分类目录中`] })
          continue
        }
        if (placement.crossRefs.some((ref) => !nodeIds.has(ref))) {
          invalid.push({ candidate, reasons: ['跨域引用指向不存在的分类节点'] })
          continue
        }
      }
      candidates.push(candidate)
    }
    return candidates
  }

  private saveTaxonomyIfNeeded(
    nodes: readonly TaxonomyNode[],
    assignments: readonly TaxonomyAssignment[],
    errors: string[],
  ): void {
    if (nodes.length === 0 && assignments.length === 0) return
    try {
      saveTaxonomy(this.deps.config, { nodes, assignments })
    } catch (error) {
      errors.push(`分类索引写入失败：${errorMessage(error)}`)
    }
  }

  private async synthesize(input: {
    recovery: Recovery
    runId: string
    parentSessionId: string | undefined
    projectPath: string
    batches: ReadonlyArray<{
      readonly domainId: string
      readonly materials: readonly RebuildMaterial[]
    }>
    libraryIndex: (domainId: string, batch: readonly RebuildMaterial[]) => string
    taxonomyText: string
    controller: AbortController
    errors: string[]
    conflicts: RebuildCandidateConflict[]
  }): Promise<{
    merged: Map<string, RebuildCandidate>
    invalid: Array<{ candidate: RebuildCandidate; reasons: string[] }>
    nodes: TaxonomyNode[]
    processedEvidence: string[]
    failure: string
    batchIssue: string
  }> {
    const merged = new Map<string, RebuildCandidate>()
    const invalid: Array<{ candidate: RebuildCandidate; reasons: string[] }> = []
    const nodes: TaxonomyNode[] = []
    const log: RebuildBatchLogEntry[] = []
    const processedEvidence: string[] = []
    let discarded = 0
    let unverified = ''
    for (const [index, plan] of input.batches.entries()) {
      try {
        input.controller.signal.throwIfAborted()
      } catch {
        break
      }
      const batch = plan.materials
      const startedAt = Date.now()
      const result = await this.runBatch({
        recovery: input.recovery,
        runId: input.runId,
        parentSessionId: input.parentSessionId,
        projectPath: input.projectPath,
        batch,
        errors: input.errors,
        index,
        total: input.batches.length,
        libraryIndex: input.libraryIndex(plan.domainId, batch),
        taxonomyText: input.taxonomyText,
        controller: input.controller,
      })
      const durationMs = Date.now() - startedAt
      if (result.error) input.errors.push(result.error)
      const firstRejected = result.rejected[0]
      if (firstRejected) {
        discarded += result.rejected.length
        input.errors.push(
          `批次 ${index + 1} 丢弃 ${result.rejected.length} 条候选：${firstRejected.reason}`,
        )
      }
      const checked = checkBatchEvidence(result, batch)
      invalid.push(...checked.invalid)
      if (!checked.error) nodes.push(...result.nodes)
      mergeCandidateConflicts(merged, checked.valid, input.conflicts)
      if (checked.complete) {
        processedEvidence.push(...batch.map(({ evidenceId }) => evidenceId))
      }
      log.push({
        index: index + 1,
        domain: plan.domainId,
        materials: batch.length,
        candidates: checked.valid.length,
        status: checked.error ? 'failed' : 'ok',
        durationMs,
        ...(result.reusedOutput === true ? { reused: true, reusedOutput: true } : {}),
        error: checked.error,
      })
      this.patch(input.runId, {
        batchesDone: index + 1,
        candidates: merged.size,
        batchLogJson: JSON.stringify(log),
      })
      if (result.unverifiedDispatch === true) {
        unverified = result.error
        break
      }
    }
    const { failure, batchIssue } = batchProblems(log, discarded)
    return { merged, invalid, nodes, processedEvidence, failure: unverified || failure, batchIssue }
  }

  private async runBatch(input: {
    recovery: Recovery
    runId: string
    parentSessionId: string | undefined
    projectPath: string
    batch: readonly RebuildMaterial[]
    errors: string[]
    attempt?: 1 | 2
    index: number
    total: number
    libraryIndex: string
    taxonomyText: string
    controller: AbortController
  }): Promise<BatchResult> {
    const attempt = input.attempt ?? 1
    const prompt = libraryRebuildPrompt({
      materials: input.batch,
      libraryIndex: input.libraryIndex,
      taxonomyText: input.taxonomyText,
      batch: input.index + 1,
      batches: input.total,
    })
    const transcriptPath = join(
      sessionsDir(this.deps.config),
      `library-rebuild-${input.runId}-b${input.index + 1}${attempt === 2 ? '-retry' : ''}.jsonl`,
    )
    mkdirSync(dirname(transcriptPath), { recursive: true })
    const parentWorkKey = `library-rebuild:${input.runId}`
    let result: BatchResponse
    try {
      const receiptPath = join(
        projectDir(this.deps.config),
        'library-rebuild',
        input.runId,
        `batch-${input.index + 1}-${attempt}.json`,
      )
      const dispatch = () =>
        this.deps.runner.run({
          role: AGENT_PRODUCT,
          cwd: input.projectPath,
          attempt,
          prompt:
            attempt === 1
              ? prompt
              : `上次仅返回了工具调用。本轮无法执行工具，请直接根据所附证据返回候选 JSON。\n${prompt}`,
          permission: 'workspace-write',
          timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
          transcriptPath,
          parentSessionId: input.parentSessionId,
          parentWorkKey,
          workKey: `${parentWorkKey}:batch:${input.index + 1}`,
          signal: input.controller.signal,
          tools: 'none',
        })
      const key = sha256Of(JSON.stringify([input.projectPath, prompt, attempt]))
      result =
        this.deps.publishVersion && input.recovery.responses[key] === undefined
          ? await batchResponse(receiptPath, dispatch)
          : await this.checkpointResponse(input.runId, input.recovery, key, dispatch)
    } catch (error) {
      return {
        candidates: [],
        nodes: [],
        error: `批次 ${input.index + 1} 调用失败，待核对：${errorMessage(error)}`,
        unverifiedDispatch: true,
        rejected: [],
      }
    }
    if (!result.completed) {
      return {
        candidates: [],
        nodes: [],
        error: `批次 ${input.index + 1} 未完成：${result.reason}`,
        rejected: [],
        reusedOutput: result.reusedOutput,
      }
    }
    try {
      const parsed = parseRebuildOutput(result.text, input.batch)
      return {
        candidates: parsed.candidates,
        nodes: parsed.nodes,
        error: '',
        rejected: parsed.rejected,
        reusedOutput: result.reusedOutput,
      }
    } catch (error) {
      if (
        error instanceof RebuildToolCallError &&
        attempt === 1 &&
        !result.calledTools &&
        !input.controller.signal.aborted
      ) {
        input.errors.push(`批次 ${input.index + 1} 首次输出不可用：${error.message}，补问一次`)
        return this.runBatch({ ...input, attempt: 2 })
      }
      return {
        candidates: [],
        nodes: [],
        error: `批次 ${input.index + 1} 输出不可用：${errorMessage(error)}`,
        rejected: [],
        reusedOutput: result.reusedOutput,
      }
    }
  }

  private async checkpointResponse(
    runId: string,
    state: Recovery,
    key: string,
    dispatch: () => Promise<AgentRunResult>,
  ): Promise<BatchResponse> {
    const save = () =>
      this.deps.store.saveCheckpoint(this.deps.config.project, runId, JSON.stringify(state))
    const cached = state.responses[key]
    if (cached !== undefined) {
      save()
      return { completed: true, calledTools: false, text: cached, reason: '', reusedOutput: true }
    }
    state.pending = key
    save()
    const result = await dispatch()
    state.pending = ''
    if (result.status === 'completed') {
      state.responses[key] = result.text
      save()
    }
    return {
      completed: result.status === 'completed',
      calledTools: result.toolCalls.length > 0,
      text: result.text,
      reason: result.reason || result.status,
      reusedOutput: false,
    }
  }

  private patch(
    runId: string,
    patch: Partial<Omit<LibraryRebuildRun, 'runId' | 'project' | 'startedAt'>>,
  ): void {
    this.deps.store.update(runId, patch)
  }

  private fail(runId: string, error: unknown): void {
    bestEffort(() => {
      this.patch(runId, {
        status: 'failed',
        stage: 'done',
        error: errorMessage(error),
        finishedAt: this.now(),
      })
    })
  }

  private cancelled(runId: string): void {
    this.patch(runId, {
      status: 'cancelled',
      stage: 'done',
      finishedAt: this.now(),
      error: '已取消；未发布任何条目',
    })
  }

  private previousPublished(
    existing: readonly RebuildEntrySnapshot[],
  ): Map<string, PreviousPublishedEntry> {
    const previous = new Map<string, PreviousPublishedEntry>()
    const runs = new Map<string, Map<string, PreviousPublishedEntry>>()
    for (const entry of existing) {
      const runId = /^library-rebuild:([^#]+)#/u.exec(entry.source)?.[1]
      if (runId === undefined) continue
      let items = runs.get(runId)
      if (!items) {
        items = this.publishedForRun(runId)
        runs.set(runId, items)
      }
      const item = items.get(entry.id)
      if (item) previous.set(entry.id, item)
    }
    return previous
  }

  private publishedForRun(runId: string): Map<string, PreviousPublishedEntry> {
    const latest = this.deps.store.get(runId)
    if (!latest || latest.status !== 'done' || latest.project !== this.deps.config.project)
      return new Map()
    let parsed: unknown
    try {
      parsed = JSON.parse(latest.publishedJson)
    } catch {
      return new Map()
    }
    if (!Array.isArray(parsed)) return new Map()
    const map = new Map<string, PreviousPublishedEntry>()
    for (const item of parsed) {
      const record = asRecord(item)
      if (!record) continue
      const id = typeof record['id'] === 'string' ? record['id'] : ''
      const sha256 = typeof record['sha256'] === 'string' ? record['sha256'] : ''
      const fingerprint = typeof record['fingerprint'] === 'string' ? record['fingerprint'] : ''
      if (id && sha256 && fingerprint) map.set(id, { id, sha256, fingerprint })
    }
    return map
  }

  private publish(
    plan: RebuildPlan,
    { errors, skipped }: { errors: string[]; skipped: string[] },
    runId: string,
    baseline: LibraryBaseline,
  ): PublishedEntry[] {
    const projectPath = this.deps.config.projectPath
    const candidates = new Map<string, RebuildCandidate>()
    for (const review of plan.reviews) {
      if (review.kind === 'create') {
        candidates.set(review.candidate.id, review.candidate)
      } else if (review.kind === 'update' || review.kind === 'conflict') {
        candidates.set(review.id, review.candidate)
      }
    }
    if (this.deps.publishVersion) {
      return this.publishVersions({ plan, candidates, errors, runId, baseline })
    }
    const published: PublishedEntry[] = []
    const changes: LibraryDocumentChange[] = []
    for (const item of plan.publish) {
      const full = join(projectPath, item.path)
      if (item.action === 'update' && item.replacesSha) {
        if (sha256File(full) !== item.replacesSha) {
          skipped.push(`${item.id}：文件与上次发布摘要不一致，按人工改动保护，跳过更新`)
          continue
        }
      }
      changes.push({
        path: item.path,
        content: item.content,
        expectedSha256: item.replacesSha || undefined,
      })
      const candidate = candidates.get(item.id)
      published.push({
        id: item.id,
        sha256: sha256Of(item.content),
        fingerprint: candidate ? candidateFingerprint(candidate) : '',
      })
    }
    if (!changes.length) return []
    try {
      publishLibraryDocuments(projectPath, changes, (library) =>
        this.deps.sync?.(library.entries, this.now()),
      )
      return published
    } catch (error) {
      errors.push(`需求库发布失败：${errorMessage(error)}`)
      return []
    }
  }

  private publishVersions(input: {
    plan: RebuildPlan
    candidates: ReadonlyMap<string, RebuildCandidate>
    errors: string[]
    runId: string
    baseline: LibraryBaseline
  }): PublishedEntry[] {
    const { plan, candidates, errors, runId, baseline } = input
    const published: PublishedEntry[] = []
    for (const item of plan.publish) {
      const candidate = candidates.get(item.id)
      const receipt = {
        id: item.id,
        sha256: sha256Of(item.content),
        fingerprint: candidate ? candidateFingerprint(candidate) : '',
      }
      const result = this.deps.publishVersion?.({
        id: item.id,
        body: item.content,
        sourcePath: item.path,
        changeReason: `需求库重建 ${runId}`,
        changedBy: 'library-rebuild',
        now: this.now(),
        afterWrite: () =>
          this.patch(runId, {
            published: published.length + 1,
            drafts: published.length + 1,
            publishedJson: JSON.stringify([...published, receipt]),
          }),
        ...(item.replacesSha === ''
          ? {}
          : {
              expectedSha: item.replacesSha,
              expectedVersion: baseline.metadata.find((row) => row.id === item.id)?.entryVersion,
            }),
      })
      if (!result || !result.ok) {
        errors.push(`${item.id}：${result?.ok === false ? result.reason : '写入失败'}`)
        continue
      }
      published.push(receipt)
    }
    return published
  }

  private writeReport(input: {
    outcome: ReturnType<typeof rebuildOutcome>
    runId: string
    baseline: ReturnType<typeof baselineSummary>
    plan: RebuildPlan
    summary: RebuildReviewSummary
    published: readonly PublishedEntry[]
    errors: readonly string[]
    materials: RebuildMaterials
    candidates: readonly RebuildCandidate[]
    invalidCandidates: ReadonlyArray<{ candidate: RebuildCandidate; reasons: string[] }>
    conflicts: readonly RebuildCandidateConflict[]
    taxonomy: { nodes: readonly TaxonomyNode[]; assignments: readonly TaxonomyAssignment[] }
    domains: {
      batches: ReadonlyArray<{ domainId: string; materials: number }>
      overBudget: Readonly<Record<string, number>>
      insufficient: readonly string[]
      materials: ReadonlyArray<{ domainId: string; count: number }>
    }
    mergeSuggestions: ReadonlyArray<{ id: string; kind: string; matchedId: string; reason: string }>
    unclassifiedEntries: readonly string[]
    completedEvidence: readonly string[]
    remainingMaterials: number
  }): string {
    const dir = join(projectDir(this.deps.config), 'library-rebuild', input.runId)
    mkdirSync(dir, { recursive: true })
    const completedIds = new Set(input.completedEvidence)
    const detail = {
      runId: input.runId,
      project: this.deps.config.project,
      generatedAt: this.now(),
      outcome: input.outcome,
      baseline: input.baseline,
      totalMaterials: input.materials.materials.length,
      processedMaterials: input.completedEvidence.length,
      materials: input.materials.counts,
      skipped: input.materials.skipped,
      errors: input.errors,
      candidates: input.candidates,
      invalidCandidates: input.invalidCandidates,
      conflicts: input.conflicts,
      taxonomy: input.taxonomy,
      domains: input.domains,
      mergeSuggestions: input.mergeSuggestions,
      unclassifiedEntries: input.unclassifiedEntries,
      completedEvidence: input.completedEvidence,
      remainingMaterials: input.remainingMaterials,
      remainingEvidence: input.materials.materials
        .map(({ evidenceId }) => evidenceId)
        .filter((id) => !completedIds.has(id)),
      reviews: input.plan.reviews,
      published: input.published,
      overflow: input.plan.overflow,
      summary: input.summary,
    }
    writeReportPart(join(dir, 'run.json'), `${JSON.stringify(detail, null, 2)}\n`)
    const lines = [
      `# 需求库重建报告 ${input.runId}`,
      '',
      `- 项目：${this.deps.config.project}`,
      `- 材料：${Object.entries(input.materials.counts)
        .map(([kind, count]) => `${kind} ${count}`)
        .join('、')}`,
      `- 基线共 ${input.baseline.total} 条，可读 ${input.baseline.readable} 条，缺失 ${input.baseline.missing} 条，来源 ${input.baseline.source}${input.baseline.incomplete ? '（不完整）' : ''}`,
      ...input.baseline.issues.map((issue) => `- ${issue.id} ${issue.reason}`),
      `- 已处理材料 ${input.completedEvidence.length}/${input.materials.materials.length}`,
      `- 发布：${input.published.length} 条（新建/更新，均为 draft）`,
      `- 待确认提案 ${input.summary.proposed} 条，失效待核对 ${input.summary.stale} 条`,
      ...input.plan.reviews.flatMap((review) =>
        review.kind === 'proposed' || review.kind === 'stale'
          ? [`- ${review.id} · ${review.kind} · ${review.reason}`]
          : [],
      ),
      `- 保留：${input.summary.unchanged}；冲突：${input.summary.conflicts}；未决：${input.summary.unresolved}；超容量：${input.summary.overflow}`,
      '',
      '## 发布条目',
      ...(input.published.length > 0
        ? input.published.map((entry) => `- ${entry.id}`)
        : ['（无）']),
      '',
      '## 跳过与失败',
      ...(input.errors.length > 0 ? input.errors.map((line) => `- ${line}`) : ['（无）']),
      '',
      '## 分域覆盖',
      ...(input.domains.batches.length > 0
        ? input.domains.batches.map((batch) => `- ${batch.domainId}：材料 ${batch.materials} 条`)
        : ['（无分域批次）']),
      ...Object.entries(input.domains.overBudget).map(
        ([domainId, count]) => `- ${domainId}：${count} 批超出预算，仅在报告中可见`,
      ),
      ...input.domains.insufficient.map((domainId) => `- ${domainId}：本轮没有匹配材料`),
      ...input.unclassifiedEntries.map((id) => `- ${id}：待归类`),
      '',
      '## 归并建议',
      ...(input.mergeSuggestions.length > 0
        ? input.mergeSuggestions.map(
            (item) => `- ${item.id} → ${item.matchedId}：${item.kind}，${item.reason}`,
          )
        : ['（无）']),
      '',
      '## 同 id 冲突（未发布，保留两边）',
      ...(input.conflicts.length > 0
        ? input.conflicts.flatMap((item) => [
            `- ${item.id}：${item.reason}`,
            `  - 左边：${item.left.behavior}（证据 ${item.left.evidence.map((entry) => entry.evidenceId).join('、')}）`,
            `  - 右边：${item.right.behavior}（证据 ${item.right.evidence.map((entry) => entry.evidenceId).join('、')}）`,
          ])
        : ['（无）']),
      '',
      '## 证据核对失败（未发布）',
      ...(input.invalidCandidates.length > 0
        ? input.invalidCandidates.map(
            (item) => `- ${item.candidate.id}：${item.reasons.join('；')}`,
          )
        : ['（无）']),
      '',
      '## 冲突与未决',
      ...input.plan.reviews
        .filter((review) => review.kind === 'conflict' || review.kind === 'unresolved')
        .map((review) => `- ${review.id}：${review.reason}`),
      ...(input.plan.overflow.length > 0
        ? input.plan.overflow.map((id) => `- ${id}：整库容量已满，仅在报告中可见`)
        : []),
      '',
    ]
    writeReportPart(join(dir, 'report.md'), `${lines.join('\n')}\n`)
    return dir
  }
}

function rebuildOutcome(input: {
  batchIssue: string
  failure: string
  publishError: string | undefined
  indexError: string | undefined
  placementError: string | undefined
  placed: number
}): { status: 'failed' | 'done'; error: string } {
  const failure = input.failure || (input.publishError ?? input.indexError ?? '')
  const placement = input.placementError ?? ''
  return {
    status: failure || (placement && input.placed === 0) ? 'failed' : 'done',
    error: failure || placement || (input.batchIssue ? '部分完成：' + input.batchIssue : ''),
  }
}

function writeReportPart(path: string, content: string): void {
  if (!writeAtomic(path, content)) throw new RebuildError(`报告写入失败：${basename(path)}`)
}

function hostReleased(pid: number): boolean {
  if (pid === process.pid) return true
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return asRecord(error)?.['code'] === 'ESRCH'
  }
}

function checkBatchPlan(input: {
  dir: string
  run: LibraryRebuildRun
  completed: ReadonlySet<string>
  batches: ReadonlyArray<{ materials: readonly RebuildMaterial[] }>
  existing: readonly RebuildEntrySnapshot[]
  taxonomy: LibraryTaxonomy
  projectPath: string
}) {
  const { dir, run, completed, batches } = input
  const path = join(dir, 'batch-plan.json')
  const plan = JSON.stringify({
    project: run.project,
    runId: run.runId,
    completedEvidence: [...completed],
    projectPath: sha256Of(realpathSync(input.projectPath)),
    context: sha256Of(JSON.stringify([input.existing, input.taxonomy])),
    batches: batches.map((batch) => sha256Of(JSON.stringify(batch.materials))),
  })
  if (run.status !== 'failed') {
    writeCheckpoint(path, plan)
    return
  }
  if (readFileSync(path, 'utf8') !== plan)
    throw new RebuildError('材料、项目、分类或需求库基线已变化，待核对')
  verifyBatchReceipts(dir, batches.length, run.batchesDone)
}

function verifyBatchReceipts(dir: string, count: number, done: number) {
  for (let i = 0; i < count; i++) {
    for (const attempt of [1, 2]) {
      verifyDispatch(join(dir, `batch-${i + 1}-${attempt}.json`), attempt === 1 && i < done)
    }
  }
}

function writeCheckpoint(path: string, body: string): void {
  if (!writeAtomic(path, body, 0o600))
    throw new RebuildError(`回执 ${basename(path)} 未能写入，待核对`)
}

interface BatchResponse {
  reusedOutput: boolean
  completed: boolean
  calledTools: boolean
  text: string
  reason: string
}

function receiptDigest(path: string, payload: string): string {
  return sha256Of(JSON.stringify([basename(dirname(path)), basename(path), payload]))
}

function parseReceiptRecord(raw: string) {
  try {
    return asRecord(JSON.parse(raw))
  } catch {
    throw new RebuildError('回执内容无法解析，待核对')
  }
}

function readBatchResponse(path: string): BatchResponse {
  const receipt = parseReceiptRecord(readFileSync(path, 'utf8'))
  if (receipt?.['state'] === 'issued') {
    throw new RebuildError(`批次 ${basename(path)} 已派发且缺少返回回执，待核对`)
  }
  const payload = receipt?.['payload']
  if (typeof payload !== 'string' || receipt?.['digest'] !== receiptDigest(path, payload)) {
    throw new RebuildError('批次回执摘要不一致，待核对')
  }
  const response = parseReceiptRecord(payload)
  const completed = response?.['completed']
  const calledTools = response?.['calledTools']
  const text = response?.['text']
  const reason = response?.['reason']
  if (
    typeof completed !== 'boolean' ||
    typeof calledTools !== 'boolean' ||
    typeof text !== 'string' ||
    typeof reason !== 'string'
  ) {
    throw new RebuildError('批次回执内容缺失，待核对')
  }
  return { completed, calledTools, text, reason, reusedOutput: true }
}

function verifyDispatch(path: string, logged: boolean): void {
  if (existsSync(path)) {
    readBatchResponse(path)
    return
  }
  if (logged) {
    throw new RebuildError(`批次 ${basename(path)} 缺少完整调用回执，待核对`)
  }
}

async function batchResponse(
  path: string,
  call: () => Promise<AgentRunResult>,
): Promise<BatchResponse> {
  if (existsSync(path)) return readBatchResponse(path)
  writeFileSync(path, '{"state":"issued"}', { flag: 'wx', mode: 0o600 })
  const result = await call()
  const response = {
    completed: result.status === 'completed',
    calledTools: result.toolCalls.length > 0,
    text: result.text,
    reason: result.reason || result.status,
  }
  const payload = JSON.stringify({
    ...response,
    sessionId: result.sessionId,
    durationMs: result.durationMs,
  })
  writeCheckpoint(path, JSON.stringify({ payload, digest: receiptDigest(path, payload) }))
  return { ...response, reusedOutput: false }
}

function savedEvidence(
  saved: Record<string, unknown> | undefined,
  run: LibraryRebuildRun,
): Set<string> {
  const values = saved?.['completedEvidence']
  if (!isEvidenceList(values)) {
    throw new RebuildError('重建报告没有续跑记录，待核对')
  }
  if (saved?.['runId'] !== run.runId || saved['project'] !== run.project) {
    throw new RebuildError('重建记录的运行或项目身份不一致，待核对')
  }
  return new Set(values)
}

function completedBatchEvidence(input: {
  processedEvidence: readonly string[]
  plan: RebuildPlan
  published: readonly PublishedEntry[]
  invalidCandidates: ReadonlyArray<{ candidate: RebuildCandidate }>
  conflicts: readonly RebuildCandidateConflict[]
  proposalsSaved: boolean
}): string[] {
  const { plan, published, invalidCandidates, conflicts, proposalsSaved } = input
  const publishedIds = new Set(published.map(({ id }) => id))
  const pending = new Set<string>()
  const hold = (candidate: RebuildCandidate) => {
    for (const evidence of candidate.evidence) pending.add(evidence.evidenceId)
  }
  for (const { candidate } of invalidCandidates) hold(candidate)
  for (const review of plan.reviews) {
    if (review.kind === 'unchanged') continue
    if (review.kind === 'create' || review.kind === 'update') {
      if (publishedIds.has(review.candidate.id)) continue
    } else if (review.kind === 'proposed' || review.kind === 'stale') {
      if (proposalsSaved) continue
    }
    hold(review.candidate)
  }
  for (const conflict of conflicts) {
    hold(conflict.left)
    hold(conflict.right)
  }
  return input.processedEvidence.filter((id) => !pending.has(id))
}

function emptyRun(input: {
  runId: string
  project: string
  startedAt: string
  requestedBy: string
  source: string
}): LibraryRebuildRun {
  return {
    runId: input.runId,
    project: input.project,
    status: 'queued',
    stage: 'collect',
    requestedBy: input.requestedBy,
    source: input.source,
    pid: process.pid,
    batchLogJson: '[]',
    materials: 0,
    batches: 0,
    batchesDone: 0,
    candidates: 0,
    published: 0,
    drafts: 0,
    conflicts: 0,
    unresolved: 0,
    error: '',
    startedAt: input.startedAt,
    finishedAt: '',
    reportPath: '',
    publishedJson: '[]',
  }
}

function stamp(iso: string): string {
  return iso.replace(/[^0-9]/g, '').slice(0, 14)
}

function taxonomyTextOf(taxonomy: LibraryTaxonomy): string {
  return [
    ...taxonomy.nodes.map(
      (node) =>
        `- ${node.id}｜${node.name}${node.parent ? `（上级 ${node.parent}）` : ''}${node.scope ? `｜${node.scope}` : ''}`,
    ),
    ...(taxonomy.assignments.length > 0 ? [`已归属条目：${taxonomy.assignments.length} 条`] : []),
  ].join('\n')
}

function mergeRebuildNodes(
  existing: readonly TaxonomyNode[],
  proposed: readonly TaxonomyNode[],
  errors: string[],
): TaxonomyNode[] {
  const existingAliases = new Set(existing.flatMap((node) => node.aliases))
  const available = proposed.filter((node) => {
    if (!existingAliases.has(node.id) && !existingAliases.has(node.parent)) return true
    errors.push(`分类索引跳过与已有别名冲突的节点：${node.id}`)
    return false
  })
  const nodes = mergeTaxonomyNodes(existing, available)
  const seen = new Set(nodes.map((node) => node.id))
  const conflicts = new Set<string>()
  for (const node of nodes) {
    for (const alias of new Set(node.aliases)) {
      if (seen.has(alias)) conflicts.add(alias)
      seen.add(alias)
    }
  }
  if (conflicts.size === 0) return nodes

  const existingIds = new Set(existing.map((node) => node.id))
  errors.push(`分类索引跳过冲突别名：${[...conflicts].join('、')}`)
  return nodes.map((node) => {
    if (existingIds.has(node.id)) return node
    return { ...node, aliases: node.aliases.filter((alias) => !conflicts.has(alias)) }
  })
}

function mergeAssignments(
  existing: readonly TaxonomyAssignment[],
  candidates: readonly RebuildCandidate[],
): TaxonomyAssignment[] {
  const merged = new Map(existing.map((item) => [item.entryId, item]))
  for (const candidate of candidates) {
    const placement = candidate.placement
    if (!placement || placement.domain === 'unclassified') continue
    merged.set(candidate.id, {
      entryId: candidate.id,
      domain: placement.domain,
      type: placement.type,
      crossRefs: placement.crossRefs,
    })
  }
  return [...merged.values()].sort((left, right) => left.entryId.localeCompare(right.entryId))
}

function proposalDigest(item: Omit<LibraryProposal, 'digest'>): string {
  return sha256Of(
    JSON.stringify([
      item.runId,
      item.entryId,
      item.kind,
      item.baseVersion,
      item.baseSha256,
      item.draftBody,
      item.reason,
      item.sourceJson,
    ]),
  )
}

function buildProposals(
  plan: RebuildPlan,
  baseline: LibraryBaseline,
  runId: string,
  updatedAt: string,
): LibraryProposal[] {
  const proposals: LibraryProposal[] = []
  for (const review of plan.reviews) {
    if (review.kind !== 'proposed' && review.kind !== 'stale') continue
    const base = baseline.entries.find((item) => item.entry.id === review.id)
    if (!base) throw new RebuildError('无法定位提案的基线条目')
    const sources = review.candidate.evidence.filter((item) => item.kind === 'source')
    const proposal = {
      runId,
      entryId: review.id,
      kind: review.kind,
      baseVersion: base.entry.entryVersion ?? 1,
      baseSha256: base.sha256,
      draftBody: renderCandidateEntry(review.candidate, { runId, updatedAt }),
      sourceJson: JSON.stringify(sources.map(({ ref, digest }) => ({ ref, digest }))),
      reason: review.reason,
      confirmedAt: '',
    }
    proposals.push({ ...proposal, digest: proposalDigest(proposal) })
  }
  return proposals
}

function checkProposalSources(projectPath: string, json: string): void {
  const sources: unknown = JSON.parse(json)
  if (!Array.isArray(sources) || !sources.length) throw new RebuildError('提案缺少源码证据')
  const root = realpathSync(projectPath)
  for (const item of sources) {
    const source = asRecord(item)
    if (typeof source?.['ref'] !== 'string') throw new RebuildError('提案源码路径缺失')
    let file: string
    try {
      file = realpathSync(join(root, source['ref']))
    } catch {
      throw new RebuildError('提案源码已移除，请重新核对')
    }
    if (
      !file.startsWith(root + sep) ||
      source['digest'] !== `sha256:${sha256File(file).slice(0, 32)}`
    )
      throw new RebuildError('提案源码已变化，请重新核对')
  }
}

function baselineSummary(baseline: LibraryBaseline) {
  const ids = new Set(baseline.entries.map(({ entry }) => entry.id))
  const missing = baseline.metadata.filter((row) => !ids.has(row.id)).length
  return {
    total: ids.size + missing,
    readable: ids.size,
    missing,
    source: baseline.source,
    incomplete: baseline.incomplete || missing > 0,
    issues: baseline.issues,
  }
}

function sourceHints(baseline: LibraryBaseline, taxonomy: LibraryTaxonomy) {
  const paths = baseline.entries.flatMap(({ entry }) => [
    ...new Set(Array.from(entry.body.matchAll(/[\w./-]+\.[a-z0-9]+/giu), (match) => match[0])),
  ])
  return {
    paths,
    topics: [
      ...new Set(
        snapshots(baseline)
          .flatMap((row) => row.topics ?? [])
          .flatMap((topic) => topic.split(/[._-]/u))
          .filter((word) => word.length > 2),
      ),
    ],
    categories: taxonomy.nodes.flatMap((node) => [node.name, node.id, ...node.aliases]),
  }
}

function baselineContext(
  baseline: LibraryBaseline,
  taxonomy: LibraryTaxonomy,
  domainId: string,
  batch: readonly RebuildMaterial[],
): string {
  const question = [
    taxonomy.nodes.find((node) => node.id === domainId)?.name,
    ...batch.map((item) => item.ref + ' ' + item.text),
  ].join('\n')
  const relevant = applicableLibraryEntries(
    baseline.entries.map(({ entry }) => entry),
    taxonomy,
    question,
  )
  const byId = new Map(baseline.entries.map((item) => [item.entry.id, item]))
  const missing = baseline.metadata.filter((row) => !byId.has(row.id))
  const sourcePaths = batch.filter((item) => item.kind === 'source').map((item) => item.ref)
  const referenced = baseline.entries
    .map(({ entry }) => entry)
    .filter((entry) => sourcePaths.some((path) => entry.body.includes(path)))
  const selected = [...new Set([...referenced, ...relevant])].slice(0, 16)
  const bodies = selected.map((entry) => {
    const item = byId.get(entry.id)
    const content = (item?.entry.bodySha256 ?? '') !== '' ? entry.body : (item?.content ?? '')
    const excerpt = redactSecrets(content).slice(0, 3000)
    return `[${entry.id}] ${entry.status} v${entry.entryVersion ?? 1}\n${excerpt}${content.length > 3000 ? '（正文截断）' : ''}`
  })
  return [
    redactSecrets(renderLibraryIndex(relevant)),
    ...bodies,
    ...missing.map(
      (row) => `[${row.id}] ${row.status} 正文缺失，保留元数据：${row.title} · ${row.summary}`,
    ),
  ]
    .filter(Boolean)
    .join('\n')
}

function snapshots(baseline: LibraryBaseline): RebuildEntrySnapshot[] {
  const rows = new Map<string, RebuildEntrySnapshot>()
  for (const row of baseline.metadata)
    rows.set(row.id, {
      id: row.id,
      status: row.status,
      metadataOnly: true,
      path: row.path,
      sha256: row.sha256,
      source: row.source,
      title: row.title,
      topics: row.topics,
      summary: row.summary,
    })
  for (const item of baseline.entries)
    rows.set(item.entry.id, {
      id: item.entry.id,
      status: item.entry.status,
      body: item.entry.body,
      path: item.entry.path,
      sha256: item.sha256,
      source: item.entry.source,
      title: item.entry.title,
      topics: item.entry.topics,
      summary: item.entry.summary,
    })
  return [...rows.values()]
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function sha256File(path: string): string {
  try {
    return sha256Of(readFileSync(path, 'utf8'))
  } catch {
    return ''
  }
}

function publishedEntries(json: string): Array<{ readonly id: string; readonly sha256: string }> {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const entries: Array<{ id: string; sha256: string }> = []
  for (const item of parsed) {
    const record = asRecord(item)
    if (!record) continue
    const id = typeof record['id'] === 'string' ? record['id'] : ''
    if (!id) continue
    entries.push({ id, sha256: typeof record['sha256'] === 'string' ? record['sha256'] : '' })
  }
  return entries
}

function confirmOne(input: {
  readonly entry: { readonly path: string; readonly status: string; readonly source: string }
  readonly projectPath: string
  readonly source: string
  readonly today: string
  readonly expectedSha: string
}): { readonly change?: LibraryDocumentChange; readonly reason: string } {
  const { entry, projectPath, source, today, expectedSha } = input
  if (entry.status === 'confirmed') return { reason: '' }
  if (entry.status !== 'draft') return { reason: '不是草稿' }
  if (!entry.source.startsWith('library-rebuild:')) return { reason: '不是重建草稿' }
  const full = join(projectPath, entry.path)
  let text: string
  try {
    text = readFileSync(full, 'utf8')
  } catch {
    return { reason: '条目不可读' }
  }
  if (expectedSha && sha256Of(text) !== expectedSha) {
    return { reason: '草稿摘要已变化，需重新核对后再确认' }
  }
  const updated = headerConfirmed(text, source, today)
  if (updated === undefined || updated === '') return { reason: '无法识别条目头' }
  return {
    reason: '',
    change: { path: entry.path, content: updated, expectedSha256: sha256Of(text) },
  }
}

function headerConfirmed(text: string, source: string, today: string): string | undefined {
  const end = text.indexOf('-->')
  if (end < 0) return undefined
  const header = text.slice(0, end)
  if (!/"status"\s*:\s*"draft"/.test(header)) return undefined
  if (!/"source"\s*:\s*"[^"]*"/.test(header)) return undefined
  if (!/"updatedAt"\s*:\s*"[^"]*"/.test(header)) return undefined
  const next = header
    .replace(/"status"\s*:\s*"draft"/, '"status": "confirmed"')
    .replace(/"source"\s*:\s*"[^"]*"/, `"source": ${JSON.stringify(source)}`)
    .replace(/"updatedAt"\s*:\s*"[^"]*"/, `"updatedAt": "${today}"`)
  return `${next}${text.slice(end)}`
}

function writeAtomic(path: string, content: string, mode = 0o666): boolean {
  const temporary = `${path}.tmp-${randomUUID()}`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temporary, content, { encoding: 'utf8', mode })
    renameSync(temporary, path)
    return true
  } catch {
    bestEffort(() => {
      rmSync(temporary, { force: true })
    })
    return false
  }
}
