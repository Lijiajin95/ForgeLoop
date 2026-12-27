import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBoardFetch, createScopedBoardFetch } from '../src/runtime/board-route.js'
import type { Coordinator } from '../src/runtime/coordinator.js'
import type { ForgeLoopRuntime } from '../src/runtime/service.js'
import type { ForgeLoopConfig } from '../src/config.js'
import type { ArchitectureCommitPoint } from '../src/domain/reliability.js'
import type { LibraryRebuildRun } from '../src/records/library-rebuild-store.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import * as workspace from '../src/runtime/workspace.js'
import {
  arrayFieldOf,
  booleanFieldOf,
  recordFieldOf,
  recordOf,
  stringFieldOf,
} from './support/runtime.js'

const PROJECT = 'demo'
const BASE = 'b'.repeat(40)
const HEAD = 'a'.repeat(40)
const AT = '2026-12-12T12:00:00.000Z'
const roots: string[] = []
const databases: Database[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const db of databases.splice(0)) db.close()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  }
})

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function openRepo(root: string): { db: Database; repo: Repository } {
  const db = Database.open(join(root, 'records.sqlite'))
  databases.push(db)
  return { db, repo: new Repository(db) }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRuntimeStub(value: unknown): value is ForgeLoopRuntime {
  return isObject(value) && value['repo'] instanceof Repository
}

function runtimeStub(value: Record<string, unknown>): ForgeLoopRuntime {
  if (!isRuntimeStub(value)) throw new Error('运行时桩必须是对象')
  return value
}

function isCoordinatorStub(value: unknown): value is Coordinator {
  return isObject(value) && typeof value['abortRequirement'] === 'function'
}

function coordinatorStub(value: Record<string, unknown>): Coordinator {
  if (!isCoordinatorStub(value)) throw new Error('协调器桩必须是对象')
  return value
}

function isConfigStub(value: unknown): value is ForgeLoopConfig {
  return isObject(value) && typeof value['project'] === 'string'
}

function configStub(value: Record<string, unknown>): ForgeLoopConfig {
  if (!isConfigStub(value)) throw new Error('配置桩必须是对象')
  return value
}

function boardFetch(
  repo: Repository,
  configOverrides: Record<string, unknown> = {},
  runtimeOverrides: Record<string, unknown> = {},
): (request: Request) => Promise<Response> {
  const runtime = runtimeStub({
    repo,
    reliability: (window: string) => ({ window: { key: window } }),
    libraryRebuild: { pendingProposals: () => [] },
    ...runtimeOverrides,
  })
  const config = configStub({
    owner: 'owner',
    project: PROJECT,
    projectPath: '',
    recordsRoot: '',
    clientEntryFile: '',
    ...configOverrides,
  })
  return createBoardFetch(runtime, config, coordinatorStub({ abortRequirement: () => true }))
}

interface RouteResponse {
  readonly status: number
  readonly body: Record<string, unknown>
}

async function post(
  fetch: (request: Request) => Promise<Response>,
  body: unknown,
): Promise<RouteResponse> {
  const request = new Request('http://127.0.0.1/board', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  const response = await fetch(request)
  const payload: unknown = await response.json()
  return { status: response.status, body: recordOf(payload, '看板响应') }
}

function okValue(body: Record<string, unknown>): Record<string, unknown> {
  return recordFieldOf(body, 'value')
}

function failureCode(body: Record<string, unknown>): string {
  return stringFieldOf(recordFieldOf(body, 'error'), 'code')
}

function entryId(value: unknown): string {
  return stringFieldOf(recordOf(value, '条目'), 'id')
}

function architecturePoint(commit: string): ArchitectureCommitPoint {
  return {
    commit,
    committedAt: AT,
    policySha256: '1'.repeat(64),
    checkerSha256: '2'.repeat(64),
    measurementSha256: '3'.repeat(64),
    parentCommit: null,
    observations: { propagationCost: 0.25 },
    metrics: { modules: 2, dependencyEdges: 1, crossLayerEdges: 0, crossLayerRatio: 0 },
    fitnessFunctions: [{ id: 'layers', threshold: 0, observed: 0, status: 'passed' }],
  }
}

function writeStage(_command: string, args: readonly string[]): Promise<workspace.CommandResult> {
  const index = args.indexOf('--db')
  const path = args[index + 1]
  if (index < 0 || path === undefined || path === '') throw new Error('缺少暂存路径')
  const stage = Database.open(path)
  try {
    const repository = new Repository(stage)
    repository.architectureP1.replaceSnapshot({
      project: PROJECT,
      commit: HEAD,
      generatedAt: AT,
      algorithmVersion: 'v1',
      payload: { commit: HEAD, fileCount: 1 },
    })
    repository.architectureP1.recordRun({
      project: PROJECT,
      refCommit: HEAD,
      generatedAt: AT,
      payload: { ref: HEAD },
    })
  } finally {
    stage.close()
  }
  return Promise.resolve({ code: 0, stdout: JSON.stringify({}), stderr: '' })
}

describe('architecture board routes', () => {
  it('validates and serves delivery and detail metric reads', async () => {
    const root = tempRoot('mbb-board-metrics-')
    const { db, repo } = openRepo(root)
    repo.architectureP1.replaceSnapshot({
      project: PROJECT,
      commit: HEAD,
      generatedAt: AT,
      algorithmVersion: 'v1',
      payload: { commit: HEAD, committedAt: AT, fileCount: 1 },
    })
    db.handle
      .prepare(
        "INSERT INTO requirements(req_id,project,created_at,status) VALUES('r1',?,?,'committed')",
      )
      .run(PROJECT, new Date().toISOString())
    const fetch = boardFetch(repo, { projectPath: root })

    const delivery = await post(fetch, { endpoint: 'architecture-delivery', window: '7d' })
    expect(delivery.status).toBe(200)
    expect(okValue(delivery.body)).toMatchObject({
      items: [{ id: 'r1' }],
      exclusions: [],
    })
    const range = recordFieldOf(okValue(delivery.body), 'range')
    expect(stringFieldOf(range, 'from').length).toBeGreaterThan(0)
    expect(stringFieldOf(range, 'to').length).toBeGreaterThan(0)
    const badDelivery = await post(fetch, {
      endpoint: 'architecture-delivery',
      window: '12h',
    })
    expect(badDelivery.status).toBe(400)
    expect(failureCode(badDelivery.body)).toBe('bad_request')

    const badDetail = await post(fetch, { endpoint: 'architecture-detail', commit: 'short' })
    expect(badDetail.status).toBe(400)
    expect(failureCode(badDetail.body)).toBe('bad_request')
    const detail = await post(fetch, { endpoint: 'architecture-detail', commit: HEAD })
    expect(detail.status).toBe(200)
    expect(stringFieldOf(okValue(detail.body), 'head')).toBe(HEAD)
  })

  it('rejects invalid evaluation requests and serves compare results', async () => {
    const root = tempRoot('mbb-board-evaluate-')
    const { repo } = openRepo(root)
    const fetch = boardFetch(repo, { projectPath: root })
    const invalidBodies = [
      { endpoint: 'architecture-evaluate' },
      { endpoint: 'architecture-evaluate', commit: 'short' },
      { endpoint: 'architecture-evaluate', commit: HEAD, action: 'bogus' },
      { endpoint: 'architecture-evaluate', commit: HEAD, ticket: 't'.repeat(101) },
    ]
    for (const body of invalidBodies) {
      const response = await post(fetch, body)
      expect(response.status).toBe(400)
      expect(failureCode(response.body)).toBe('bad_request')
    }

    const missing = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      action: 'compare',
      base: BASE,
    })
    expect(missing.status).toBe(422)
    expect(failureCode(missing.body)).toBe('not_found')
    const same = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      action: 'compare',
      base: HEAD,
    })
    expect(same.status).toBe(422)
    expect(failureCode(same.body)).toBe('bad_request')

    repo.architectureMetrics.savePoint(PROJECT, architecturePoint(BASE))
    repo.architectureMetrics.savePoint(PROJECT, architecturePoint(HEAD))
    const runner = vi.spyOn(workspace, 'runCommand').mockResolvedValueOnce({
      code: 0,
      stdout: JSON.stringify({
        baseCommit: BASE,
        targetCommit: HEAD,
        comparable: true,
        algorithmVersion: 'fixed-set-pc-v1',
        result: {
          status: 'measured',
          commonModuleCount: 4,
          pcFixedBaseline: 0.25,
          pcFixedTarget: 0.5,
          addedReachablePairCount: 4,
          removedReachablePairCount: 0,
        },
      }),
      stderr: '',
    })
    const compared = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      action: 'compare',
      base: BASE,
    })
    expect(compared.status).toBe(200)
    expect(okValue(compared.body)).toMatchObject({
      base: BASE,
      target: HEAD,
      common: 4,
      before: 0.25,
      after: 0.5,
      added: 4,
      removed: 0,
    })
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('evaluates a commit and returns the evaluation receipt', async () => {
    const root = tempRoot('mbb-board-eval-ok-')
    const { repo } = openRepo(root)
    const fetch = boardFetch(repo, { projectPath: root })
    vi.spyOn(workspace, 'headCommit').mockResolvedValue(HEAD)
    const runner = vi
      .spyOn(workspace, 'runCommand')
      .mockResolvedValueOnce({
        code: 0,
        stdout: JSON.stringify({
          commit: HEAD,
          committedAt: AT,
          measurementSha256: 'd'.repeat(64),
          observations: { propagationCost: 0.5 },
          fitnessFunctions: [{ id: 'layers', status: 'passed', observed: 0, threshold: 0 }],
          observationBatches: [],
        }),
        stderr: '',
      })
      .mockImplementationOnce(writeStage)
    const response = await post(fetch, { endpoint: 'architecture-evaluate', commit: HEAD })
    expect(response.status).toBe(200)
    expect(okValue(response.body)).toMatchObject({ commit: HEAD })
    expect(runner).toHaveBeenCalledTimes(2)
    expect(repo.architectureP1.snapshot(PROJECT, HEAD)).toMatchObject({
      payload: { commit: HEAD, fileCount: 1 },
    })
  })

  it('reports progress, cancels matching tickets, and maps busy and missing commits', async () => {
    const root = tempRoot('mbb-board-eval-active-')
    const { repo } = openRepo(root)
    const fetch = boardFetch(repo, { projectPath: root })
    const head = vi.spyOn(workspace, 'headCommit').mockResolvedValue(HEAD)
    const started = Promise.withResolvers<void>()
    const delayed = Promise.withResolvers<workspace.CommandResult>()
    vi.spyOn(workspace, 'runCommand').mockImplementationOnce(() => {
      started.resolve()
      return delayed.promise
    })
    const pending = post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'run',
    })
    await started.promise

    const progress = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'run',
      action: 'progress',
    })
    expect(progress.status).toBe(200)
    expect(okValue(progress.body)).toEqual({ phase: 'scan' })
    const busy = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'other',
    })
    expect(busy.status).toBe(409)
    expect(failureCode(busy.body)).toBe('busy')
    const wrongCancel = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'wrong',
      action: 'cancel',
    })
    expect(wrongCancel.status).toBe(200)
    expect(wrongCancel.body['value']).toBe(false)
    const cancelled = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'run',
      action: 'cancel',
    })
    expect(cancelled.status).toBe(200)
    delayed.resolve({ code: 0, stdout: '{}', stderr: '' })
    const finished = await pending
    expect(finished.status).toBe(422)
    expect(failureCode(finished.body)).toBe('cancelled')

    head.mockResolvedValue(BASE)
    const missing = await post(fetch, { endpoint: 'architecture-evaluate', commit: HEAD })
    expect(missing.status).toBe(404)
    expect(failureCode(missing.body)).toBe('not_found')
  })

  it('cancels without an active job and reports idle progress', async () => {
    const root = tempRoot('mbb-board-eval-idle-')
    const { repo } = openRepo(root)
    const fetch = boardFetch(repo, { projectPath: root })
    const progress = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'run',
      action: 'progress',
    })
    expect(progress.status).toBe(200)
    expect(progress.body['value']).toBeNull()
    const cancel = await post(fetch, {
      endpoint: 'architecture-evaluate',
      commit: HEAD,
      ticket: 'run',
      action: 'cancel',
    })
    expect(cancel.status).toBe(200)
    expect(cancel.body['value']).toBe(false)
  })
})

function writeLibraryEntry(root: string, name: string, id: string, status: string): void {
  const header = {
    id,
    title: id,
    status,
    topics: ['topic'],
    summary: '摘要',
    source: 'user:test',
    updatedAt: '2026-12-12',
  }
  writeFileSync(
    join(root, 'docs/product/library', `${name}.md`),
    `<!-- library\n${JSON.stringify(header)}\n-->\n\n${id} 正文\n`,
    'utf8',
  )
}

function libraryFixture(): { root: string; repo: Repository } {
  const root = tempRoot('mbb-board-library-')
  mkdirSync(join(root, 'docs/product/library'), { recursive: true })
  return { root, repo: openRepo(root).repo }
}

function runRecord(runId: string, reportPath: string): LibraryRebuildRun {
  return {
    runId,
    project: PROJECT,
    status: 'done',
    stage: 'done',
    requestedBy: 'owner',
    source: 'test',
    pid: 1,
    batchLogJson: '[]',
    materials: 1,
    batches: 1,
    batchesDone: 1,
    candidates: 1,
    published: 1,
    drafts: 1,
    conflicts: 0,
    unresolved: 0,
    error: '',
    startedAt: AT,
    finishedAt: AT,
    reportPath,
    publishedJson: '[]',
  }
}

function proposalService() {
  const draftBody =
    '<!-- library\n' +
    JSON.stringify({
      id: 'proposal.item',
      title: '提案条目',
      status: 'draft',
      topics: ['topic'],
      summary: '摘要',
      source: 'user:test',
      updatedAt: '2026-12-12',
    }) +
    '\n-->\n\n提案正文\n'
  return {
    pendingProposals: () => [
      {
        runId: 'run-done',
        entryId: 'proposal.item',
        kind: 'proposed',
        baseVersion: 1,
        digest: 'a'.repeat(64),
        reason: '补全规则',
        beforeBody: '旧正文',
        draftBody,
      },
    ],
  }
}

describe('library board routes', () => {
  it('filters current and explicit statuses and validates paging', async () => {
    const { root, repo } = libraryFixture()
    writeLibraryEntry(root, 'confirmed', 'rules.confirmed', 'confirmed')
    writeLibraryEntry(root, 'draft', 'rules.draft', 'draft')
    writeLibraryEntry(root, 'old', 'rules.old', 'superseded')
    const fetch = boardFetch(repo, { projectPath: root, recordsRoot: join(root, 'records') })

    const all = await post(fetch, { endpoint: 'library', status: 'all' })
    expect(all.status).toBe(200)
    expect(arrayFieldOf(okValue(all.body), 'entries').map(entryId).sort()).toEqual([
      'rules.confirmed',
      'rules.draft',
      'rules.old',
    ])
    const current = await post(fetch, { endpoint: 'library', status: 'current' })
    expect(arrayFieldOf(okValue(current.body), 'entries').map(entryId).sort()).toEqual([
      'rules.confirmed',
      'rules.draft',
    ])
    const confirmed = await post(fetch, { endpoint: 'library', status: 'confirmed' })
    expect(arrayFieldOf(okValue(confirmed.body), 'entries').map(entryId)).toEqual([
      'rules.confirmed',
    ])

    for (const body of [
      { endpoint: 'library', offset: -1 },
      { endpoint: 'library', offset: '1' },
      { endpoint: 'library', limit: 0 },
      { endpoint: 'library', limit: 201 },
      { endpoint: 'library', limit: 1.5 },
    ]) {
      const response = await post(fetch, body)
      expect(response.status).toBe(400)
      expect(failureCode(response.body)).toBe('bad_request')
    }
  })

  it('serves stale warnings when a broken file prevents library refresh', async () => {
    const { root, repo } = libraryFixture()
    writeLibraryEntry(root, 'a', 'rules.a', 'confirmed')
    const fetch = boardFetch(repo, { projectPath: root, recordsRoot: join(root, 'records') })
    const fresh = await post(fetch, { endpoint: 'library' })
    expect(fresh.status).toBe(200)
    expect(booleanFieldOf(okValue(fresh.body), 'stale')).toBe(false)

    writeFileSync(
      join(root, 'docs/product/library/broken.md'),
      '<!-- library\n{broken}\n-->\n',
      'utf8',
    )
    const stale = await post(fetch, { endpoint: 'library' })
    expect(stale.status).toBe(200)
    const value = okValue(stale.body)
    expect(booleanFieldOf(value, 'stale')).toBe(true)
    expect(arrayFieldOf(value, 'warnings').length).toBeGreaterThan(0)
    expect(arrayFieldOf(value, 'entries').map(entryId)).toEqual(['rules.a'])
  })

  it('projects pending proposals and normalizes rebuild reports with invalid fields', async () => {
    const { root, repo } = libraryFixture()
    writeLibraryEntry(root, 'a', 'rules.a', 'confirmed')
    const reportDir = join(root, 'rebuild-report')
    mkdirSync(reportDir, { recursive: true })
    const reportPath = join(reportDir, 'run.json')
    repo.libraryRebuildStore.save(runRecord('run-done', reportDir))
    const fetch = boardFetch(
      repo,
      { projectPath: root, recordsRoot: join(root, 'records') },
      { libraryRebuild: proposalService() },
    )
    writeFileSync(
      reportPath,
      JSON.stringify({
        runId: 'run-done',
        project: PROJECT,
        baseline: {},
        processedMaterials: 1,
        totalMaterials: 2,
        domains: ['a'],
        mergeSuggestions: [],
        unclassifiedEntries: [],
        remainingMaterials: 1,
        errors: ['e1', 7, 'e2'],
        invalidCandidates: [{}, {}],
      }),
      'utf8',
    )
    const valid = await post(fetch, { endpoint: 'library' })
    const value = okValue(valid.body)
    const proposals = arrayFieldOf(value, 'proposals')
    expect(proposals).toHaveLength(1)
    const proposal = recordOf(proposals[0], '提案')
    expect(stringFieldOf(proposal, 'runId')).toBe('run-done')
    expect(stringFieldOf(proposal, 'title')).toBe('提案条目')
    expect(stringFieldOf(proposal, 'afterBody')).toContain('提案正文')
    expect(recordFieldOf(value, 'rebuild')).toMatchObject({
      runId: 'run-done',
      errors: ['e1', 'e2'],
      invalidCandidates: 2,
    })

    writeFileSync(reportPath, JSON.stringify([]), 'utf8')
    const nonRecord = await post(fetch, { endpoint: 'library' })
    expect(okValue(nonRecord.body)['rebuild']).toBeNull()
    writeFileSync(
      reportPath,
      JSON.stringify({
        runId: 'run-done',
        project: PROJECT,
        errors: 'bad',
        invalidCandidates: { length: 2 },
      }),
      'utf8',
    )
    const malformed = await post(fetch, { endpoint: 'library' })
    expect(recordFieldOf(okValue(malformed.body), 'rebuild')).toMatchObject({
      errors: [],
      invalidCandidates: 0,
    })
  })

  it('authorizes semantic review only inside a bound workspace session', async () => {
    const { root, repo } = libraryFixture()
    repo.architectureP1.replaceSemanticMapping(PROJECT, HEAD, 'v1', {
      mappings: { gitHistoryCandidates: [] },
      productionFiles: [],
    })
    const config = configStub({
      owner: 'owner',
      project: PROJECT,
      projectPath: root,
      recordsRoot: join(root, 'records'),
      clientEntryFile: '',
    })
    const runtime = runtimeStub({ repo, libraryRebuild: { pendingProposals: () => [] } })
    const coordinator = coordinatorStub({ abortRequirement: () => true })
    const scoped = createScopedBoardFetch((sessionId) =>
      Promise.resolve(sessionId === 'bound' ? { runtime, config, coordinator } : undefined),
    )
    const listed = await post(scoped, {
      endpoint: 'architecture-semantic-review',
      sessionId: 'bound',
      commit: HEAD,
      action: 'list',
    })
    expect(listed.status).toBe(200)
    expect(okValue(listed.body)).toMatchObject({ candidates: [], confirmed: 0 })
    const unbound = await post(scoped, {
      endpoint: 'architecture-semantic-review',
      sessionId: 'unbound',
      commit: HEAD,
      action: 'list',
    })
    expect(unbound.status).toBe(403)
    expect(failureCode(unbound.body)).toBe('workspace_unbound')
    const invalid = await post(scoped, {
      endpoint: 'architecture-semantic-review',
      sessionId: 'bound',
      commit: 'short',
      action: 'list',
    })
    expect(invalid.status).toBe(409)
    expect(failureCode(invalid.body)).toBe('conflict')
  })
})
