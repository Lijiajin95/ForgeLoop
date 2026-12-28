import { createHash, randomUUID } from 'node:crypto'
import { bestEffort } from './best-effort.js'
import { mkdirSync, realpathSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { projectDir, sessionsDir, type ForgeLoopConfig } from '../config.js'
import { parseLibraryEntry, renderLibraryIndex } from '../domain/library.js'
import { AGENT_PRODUCT } from '../domain/agents.js'
import { errorMessage } from '../domain/errors.js'
import {
  candidateFingerprint,
  renderCandidateEntry,
  parseRebuildOutput,
  prepareRebuildCorrection,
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
import { rebuildCorrectionPrompt } from './rebuild-prompts.js'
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
  readonly corrected?: number
  readonly reused?: boolean
  readonly error: string
}

interface BatchInput {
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
}

interface ModelReply {
  text: string
  reused: boolean
  toolFree: boolean
  error: string
}

interface BatchResult {
  readonly corrected?: number
  readonly reused?: boolean
  readonly candidates: readonly RebuildCandidate[]
  readonly nodes: readonly TaxonomyNode[]
  readonly error: string
  readonly rejected: readonly RejectedCandidate[]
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

function originalCandidateIndex(candidates: readonly unknown[], id: string): number | undefined {
  const matches: number[] = []
  for (const [index, item] of candidates.entries()) {
    const row = asRecord(item)
    if (row?.['id'] === id) matches.push(index)
  }
  return matches.length === 1 ? matches[0] : undefined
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
            const { id, expectedSha, expectedVersion, ...publication } = input
            if (parseLibraryEntry(publication.body, publication.sourcePath).id !== id)
              return { ok: false, reason: '条目身份不一致' }
            return publishLibraryEntry({
              ...publication,
              recordsRoot: config.recordsRoot,
              repo: { libraryStore: library },
              expected:
                expectedSha === undefined
                  ? null
                  : { version: expectedVersion ?? 1, sha256: expectedSha },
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

function publicationRecord(
  item: RebuildPlan['publish'][number],
  candidates: ReadonlyMap<string, RebuildCandidate>,
): PublishedEntry {
  const candidate = candidates.get(item.id)
  return {
    id: item.id,
    sha256: sha256Of(item.content),
    fingerprint: candidate ? candidateFingerprint(candidate) : '',
  }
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

export function hasRebuildCheckpoint(store: LibraryRebuildStore, run: LibraryRebuildRun): boolean {
  try {
    savedRecovery(store, run)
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
      const recovery = this.resumeEvidence(input.resumeFrom)
      const runId = `lrb-${stamp(this.now())}-${randomUUID().slice(0, 8)}`
      const record = emptyRun({
        runId,
        project: this.deps.config.project,
        startedAt: this.now(),
        requestedBy: input.by,
        source: input.source,
      })
      this.deps.store.save(record)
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
    const rejectedBeforePlacement = invalidCandidates.length
    const candidates = this.placeCandidates(merged, nodes, invalidCandidates)
    const misplaced = invalidCandidates.slice(rejectedBeforePlacement)
    const retryEvidence = new Set(
      misplaced.flatMap((item) => item.candidate.evidence.map((cite) => cite.evidenceId)),
    )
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

    const { fatal, issues, remainingMaterials, published, assignments } = this.publishReviewed({
      runId,
      plan,
      baseline,
      processedEvidence,
      retryEvidence,
      completedEvidence,
      taxonomy,
      nodes,
      candidates,
      errors,
      taxonomyErrors,
      failure,
      rejection: misplaced[0]?.reasons[0] ?? '',
      invalidCount: invalidCandidates.length,
      batchIssue,
      materials,
    })
    const reportPath = this.writeReport({
      runId,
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
      remainingMaterials,
    })
    const problem = fatal || (!reportPath.complete ? '重建报告写入失败' : '')
    this.patch(runId, {
      status: problem ? 'failed' : 'done',
      error: problem || (issues.length ? '部分完成：' + issues.join('、') : ''),
      stage: 'done',
      conflicts: summary.conflicts,
      unresolved: summary.unresolved,
      finishedAt: this.now(),
      reportPath: reportPath.dir,
    })
  }

  private publishReviewed(input: {
    runId: string
    plan: RebuildPlan
    baseline: LibraryBaseline
    processedEvidence: readonly string[]
    retryEvidence: ReadonlySet<string>
    completedEvidence: Set<string>
    taxonomy: LibraryTaxonomy
    nodes: readonly TaxonomyNode[]
    candidates: readonly RebuildCandidate[]
    errors: string[]
    taxonomyErrors: string[]
    failure: string
    rejection: string
    invalidCount: number
    batchIssue: string
    materials: RebuildMaterials
  }) {
    const {
      runId,
      plan,
      baseline,
      processedEvidence,
      retryEvidence,
      completedEvidence,
      taxonomy,
      nodes,
      candidates,
      errors,
      taxonomyErrors,
      failure,
      rejection,
      invalidCount,
      batchIssue,
      materials,
    } = input
    this.deps.store.saveCheckpoint(this.deps.config.project, runId, '')
    this.patch(runId, { stage: 'publish' })
    if (this.deps.publishVersion)
      this.deps.store.saveProposals(
        this.deps.config.project,
        buildProposals(plan, baseline, runId, this.now().slice(0, 10)),
      )
    const publicationErrors: string[] = []
    const skipped: string[] = []
    const published = this.publish(plan, { errors: publicationErrors, skipped }, runId, baseline)
    errors.push(...publicationErrors, ...skipped)
    const receipts = {
      published: published.length,
      drafts: published.length,
      publishedJson: JSON.stringify(published),
    }
    this.patch(runId, receipts)
    if (published.length === plan.publish.length) {
      for (const id of processedEvidence) if (!retryEvidence.has(id)) completedEvidence.add(id)
    }
    const publishedIds = new Set(published.map(({ id }) => id))
    const assignments = mergeAssignments(
      taxonomy.assignments,
      candidates.filter(({ id }) => publishedIds.has(id)),
    )
    const fatal =
      failure ||
      (!published.length ? publicationErrors.join('、') : '') ||
      (!candidates.length ? rejection : '')
    const beforeIndex = errors.length
    if (!fatal && taxonomyErrors.length === 0) this.saveTaxonomyIfNeeded(nodes, assignments, errors)
    const issues = [
      ...publicationErrors,
      ...skipped,
      ...errors.slice(beforeIndex),
      ...taxonomyErrors,
    ]
    if (rejection) issues.push(rejection)
    if (invalidCount) issues.push('未通过核对的候选 ' + invalidCount + ' 条')
    if (batchIssue) issues.push(batchIssue)
    const remainingMaterials = materials.materials.filter(
      ({ evidenceId }) => !completedEvidence.has(evidenceId),
    ).length
    if (remainingMaterials > 0) issues.push('待处理材料 ' + remainingMaterials + ' 份')
    return { fatal, issues, remainingMaterials, published, assignments }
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
        ...(result.corrected !== undefined ? { corrected: result.corrected } : {}),
        ...(result.reused === true ? { reused: true } : {}),
        status: checked.error ? 'failed' : 'ok',
        durationMs,
        error: checked.error,
      })
      this.patch(input.runId, {
        batchesDone: index + 1,
        candidates: merged.size,
        batchLogJson: JSON.stringify(log),
      })
    }
    return { merged, invalid, nodes, processedEvidence, ...batchProblems(log, discarded) }
  }

  private async runBatch(input: BatchInput): Promise<BatchResult> {
    const attempt = input.attempt ?? 1
    const prompt = libraryRebuildPrompt({
      materials: input.batch,
      libraryIndex: input.libraryIndex,
      taxonomyText: input.taxonomyText,
      batch: input.index + 1,
      batches: input.total,
    })
    const task =
      attempt === 1
        ? prompt
        : `上次仅返回了工具调用。本轮无法执行工具，请直接根据所附证据返回候选 JSON。\n${prompt}`
    const reply = await this.queryBatch(input, task, attempt, false)
    const fail = (error: string): BatchResult => ({
      error,
      candidates: [],
      nodes: [],
      rejected: [],
    })
    if (reply.error) return fail(reply.error)
    const retry = attempt === 1 && reply.toolFree && !input.controller.signal.aborted
    let parsed
    try {
      parsed = parseRebuildOutput(reply.text, input.batch)
    } catch (error) {
      if (error instanceof RebuildToolCallError && retry && !reply.reused) {
        input.errors.push(`批次 ${input.index + 1} 首次输出不可用：${error.message}，补问一次`)
        return this.runBatch({ ...input, attempt: 2 })
      }
      return fail(`批次 ${input.index + 1} 输出不可用：${errorMessage(error)}`)
    }
    const result = { ...parsed, error: '', reused: reply.reused }
    const invalid = retry ? checkBatchEvidence(result, input.batch).invalid : []
    if (!retry || (!parsed.rejected.length && invalid.length === 0)) return result
    return this.correctBatch(input, reply, result, {
      invalid,
      rawCandidates: parsed.rawCandidates,
    })
  }

  private async correctBatch(
    input: BatchInput,
    reply: ModelReply,
    result: BatchResult,
    evidence: {
      readonly invalid: ReturnType<typeof checkBatchEvidence>['invalid']
      readonly rawCandidates: readonly unknown[]
    },
  ): Promise<BatchResult> {
    const { invalid, rawCandidates } = evidence
    const extra = invalid.flatMap(({ candidate }) => {
      const index = originalCandidateIndex(rawCandidates, candidate.id)
      return index === undefined ? [] : [{ index, reason: '证据核对未通过' }]
    })
    const rejected = [...result.rejected, ...extra]
    const correction = prepareRebuildCorrection(reply.text, rejected, input.batch)
    if (!correction.requests.length) return result
    const follow = await this.queryBatch(
      input,
      rebuildCorrectionPrompt({
        requests: correction.requests,
        materials: correction.materials,
      }),
      2,
      reply.reused,
    )
    if (follow.error || !follow.toolFree) {
      input.errors.push(`批次 ${input.index + 1} 补正失败：${follow.error || '补正调用了工具'}`)
      return result
    }
    try {
      const updated = correction.apply(follow.text)
      const remaining = checkBatchEvidence({ ...updated, error: '' }, input.batch).invalid.length
      return {
        ...updated,
        error: '',
        reused: reply.reused,
        corrected: Math.max(0, rejected.length - updated.rejected.length - remaining),
      }
    } catch (error) {
      input.errors.push(`批次 ${input.index + 1} 补正结果不可用：${errorMessage(error)}`)
      return result
    }
  }

  private async queryBatch(
    input: BatchInput,
    prompt: string,
    attempt: 1 | 2,
    cacheOnly: boolean,
  ): Promise<ModelReply> {
    const transcriptPath = join(
      sessionsDir(this.deps.config),
      `library-rebuild-${input.runId}-b${input.index + 1}${attempt === 2 ? '-retry' : ''}.jsonl`,
    )
    mkdirSync(dirname(transcriptPath), { recursive: true })
    const parentWorkKey = `library-rebuild:${input.runId}`
    const key = sha256Of(JSON.stringify([input.projectPath, prompt, attempt]))
    const state = input.recovery
    const save = () =>
      this.deps.store.saveCheckpoint(this.deps.config.project, input.runId, JSON.stringify(state))
    const cached = state.responses[key]
    if (cached !== undefined) {
      save()
      return { text: cached, reused: true, toolFree: true, error: '' }
    }
    if (cacheOnly)
      return { text: '', reused: false, toolFree: false, error: '缺少可核验的补正回执' }
    state.pending = key
    save()
    let result: AgentRunResult
    try {
      result = await this.deps.runner.run({
        role: AGENT_PRODUCT,
        cwd: input.projectPath,
        attempt,
        prompt,
        permission: 'workspace-write',
        timeoutMs: this.deps.config.agent.timeoutSeconds * 1000,
        transcriptPath,
        parentSessionId: input.parentSessionId,
        parentWorkKey,
        workKey: `${parentWorkKey}:batch:${input.index + 1}`,
        signal: input.controller.signal,
        tools: 'none',
      })
    } catch (error) {
      return {
        text: '',
        reused: false,
        toolFree: false,
        error: `批次 ${input.index + 1} 调用失败：${errorMessage(error)}`,
      }
    }
    state.pending = ''
    if (result.status !== 'completed')
      return {
        text: '',
        reused: false,
        toolFree: false,
        error: `批次 ${input.index + 1} 未完成：${result.reason || result.status}`,
      }
    const toolFree = result.toolCalls.length === 0
    if (toolFree) {
      state.responses[key] = result.text
      save()
    }
    return { text: result.text, reused: false, toolFree, error: '' }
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
      published.push(publicationRecord(item, candidates))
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
      const receipt = publicationRecord(item, candidates)
      const result = this.deps.publishVersion?.({
        afterWrite: () =>
          this.patch(runId, {
            published: published.length + 1,
            drafts: published.length + 1,
            publishedJson: JSON.stringify([...published, receipt]),
          }),
        id: item.id,
        body: item.content,
        sourcePath: item.path,
        changeReason: `需求库重建 ${runId}`,
        changedBy: 'library-rebuild',
        now: this.now(),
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
  }): { dir: string; complete: boolean } {
    const dir = join(projectDir(this.deps.config), 'library-rebuild', input.runId)
    mkdirSync(dir, { recursive: true })
    const detail = {
      runId: input.runId,
      project: this.deps.config.project,
      generatedAt: this.now(),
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
      reviews: input.plan.reviews,
      published: input.published,
      overflow: input.plan.overflow,
      summary: input.summary,
    }
    const jsonSaved = writeAtomic(join(dir, 'run.json'), `${JSON.stringify(detail, null, 2)}\n`)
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
    const markdownSaved = writeAtomic(join(dir, 'report.md'), `${lines.join('\n')}\n`)
    return { dir, complete: jsonSaved && markdownSaved }
  }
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
          .flatMap((row) => row.topics)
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

type TopicSnapshot = RebuildEntrySnapshot & { readonly topics: readonly string[] }

function snapshots(baseline: LibraryBaseline): TopicSnapshot[] {
  const rows = new Map<string, TopicSnapshot>()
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

function writeAtomic(path: string, content: string): boolean {
  const temporary = `${path}.tmp-${randomUUID()}`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temporary, content, 'utf8')
    renameSync(temporary, path)
    return true
  } catch {
    bestEffort(() => {
      rmSync(temporary, { force: true })
    })
    return false
  }
}
