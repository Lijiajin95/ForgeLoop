import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../src/index.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import type { AdmissionDecision } from '../src/domain/admission.js'
import { asRecord } from '../src/domain/json.js'
import type { Requirement } from '../src/domain/requirement.js'
import { requirementDetailExtras, STAGE_ACTIVITY_LIMIT } from '../src/runtime/requirement-detail.js'
import { asyncResult } from './support/runtime.js'

/**
 * 需求详情对外契约：
 * - runtime.requirementDetail 与 Web 看板 detail 端点都稳定返回 admission/commit；
 * - 旧需求（无准入、无提交）返回 null，不抛错；
 * - 详情只读，不携带批准、推进、验收等动作字段。
 */

interface RegisteredRoute {
  path: string
  methods: string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

/** 详情不提供任何写动作；这些顶层字段名一旦出现即视为契约回归。 */
const ACTION_FIELDS: readonly string[] = [
  'actions',
  'approve',
  'advance',
  'verify',
  'accept',
  'retry',
  'stop',
  'cancel',
  'build',
  'deploy',
  'requeue',
]

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-detail-contract-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function recordsPath(): string {
  return join(dir, '.forgeloop', 'projects', 'testproj', 'records.sqlite')
}

function withRepository<T>(run: (repository: Repository) => T): T {
  const repository = new Repository(Database.open(recordsPath()))
  try {
    return run(repository)
  } finally {
    repository.close()
  }
}

function seedRequirement(reqId: string): void {
  withRepository((repository) => {
    repository.submit({
      reqId,
      project: 'testproj',
      text: '需求详情契约',
      submittedBy: 'owner',
      source: 'test',
      now: '2026-10-31T00:00:00.000Z',
    })
  })
}

function admissionDecision(admit: boolean, code: string, reason: string): AdmissionDecision {
  return {
    admit,
    code,
    reason,
    basis: {
      policyVersion: 'test-policy',
      source: 'test',
      submittedBy: 'owner',
      owner: 'owner',
      project: 'testproj',
      projectPath: dir,
      requirementVersion: 1,
      analysisVersion: 1,
      trustedSource: true,
      allowAnySource: false,
      requireOwner: false,
      codeCommitAllowed: admit,
    },
  }
}

function seedAdmission(reqId: string, createdAt = '2026-10-31T01:00:00.000Z'): void {
  withRepository((repository) => {
    repository.recordAdmission({
      requirementId: reqId,
      requirementVersion: 1,
      decision: admissionDecision(true, 'admitted', '可信来源与需求说明齐备'),
      decidedBy: 'system',
      createdAt,
    })
  })
}

function seedCommit(reqId: string, committedAt = '2026-10-31T02:00:00.000Z'): void {
  withRepository((repository) => {
    repository.recordCommit({
      requirementId: reqId,
      planVersion: 1,
      candidateSha256: 'candidate-sha',
      commitSha: 'abcdef1234567890',
      commitMessage: 'feat: 受控提交',
      checkCommand: ['npx', 'vitest', 'run'],
      checkLogPath: join(dir, 'check.log'),
      checkSha256: 'check-sha',
      files: ['packages/forgeloop/src/a.ts'],
      committedAt,
    })
  })
}

function makeRuntime(): ForgeLoopRuntime {
  const config = resolveConfig(
    {
      project: 'testproj',
      projectPath: dir,
      recordsRoot: join(dir, '.forgeloop'),
      pollSeconds: 1,
      agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
      formalTestTimeoutSeconds: 30,
      maxTaskAttempts: 2,
      failureRoundsPerGrant: 3,
      maxVerificationAttempts: 3,
    },
    dir,
  )
  return new ForgeLoopRuntime({ ctx: {}, config })
}

function fakeHost() {
  const routes: RegisteredRoute[] = []
  let cleanup: (() => unknown) | undefined
  const ctx = {
    agents: {},
    agentLoop: {},
    tools: { register: () => () => {} },
    effect(callback: () => () => unknown) {
      cleanup = callback()
      return () => {}
    },
    inject(dependencies: string[], callback: (scope: unknown) => void) {
      expect(dependencies).toEqual(['connection'])
      callback({
        connection: {
          fetch: {
            register: (route: RegisteredRoute) => {
              routes.push(route)
              return () => asyncResult(() => undefined)
            },
          },
        },
        effect: (fn: () => () => void) => {
          fn()
          return () => {}
        },
      })
    },
  }
  return { ctx, routes, cleanup: () => Promise.resolve(cleanup?.()) }
}

function start(host: ReturnType<typeof fakeHost>): void {
  apply(host.ctx, {
    recordsRoot: join(dir, '.forgeloop'),
    project: 'testproj',
    projectPath: dir,
    agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
  })
}

function post(body: string): Request {
  return new Request('http://127.0.0.1:1234/api/forgeloop/board', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
}

async function fetchDetail(
  route: RegisteredRoute,
  reqId: string,
): Promise<{ ok: boolean; value: Record<string, unknown> }> {
  const response = await route.fetch(post(JSON.stringify({ endpoint: 'detail', reqId })))
  expect(response.status).toBe(200)
  const body = asRecord(await response.json())
  const value = asRecord(body?.['value'])
  if (!body || typeof body['ok'] !== 'boolean' || !value) {
    throw new Error('需求详情响应不是预期的结构')
  }
  return { ok: body['ok'], value }
}

function onlyRoute(host: ReturnType<typeof fakeHost>): RegisteredRoute {
  const route = host.routes.at(0)
  if (!route) throw new Error('宿主没有注册需求详情路由')
  return route
}

function requirementOf(repository: Repository, reqId: string): Requirement {
  const requirement = repository.getRequirement(reqId)
  if (!requirement) throw new Error(`未找到需求 ${reqId}`)
  return requirement
}

function expectReadOnly(view: Record<string, unknown>): void {
  for (const field of ACTION_FIELDS) expect(view).not.toHaveProperty(field)
  expect(view).not.toHaveProperty('actions')
}

describe('requirement detail evidence contract', () => {
  it('keeps admission and commit present and null for an old requirement through the runtime method', () => {
    seedRequirement('req-old-runtime')
    const runtime = makeRuntime()
    try {
      const result = runtime.requirementDetail('req-old-runtime')
      expect(result.ok, result.message).toBe(true)
      const view = asRecord(result.data)
      if (!view) throw new Error('需求详情缺少数据')
      expect(view).toHaveProperty('admission', null)
      expect(view).toHaveProperty('commit', null)
      expectReadOnly(view)
    } finally {
      runtime.close()
    }
  })

  it('returns the recorded evidence through the runtime method', () => {
    seedRequirement('req-full-runtime')
    seedAdmission('req-full-runtime')
    seedCommit('req-full-runtime')
    const runtime = makeRuntime()
    try {
      const result = runtime.requirementDetail('req-full-runtime')
      expect(result.ok, result.message).toBe(true)
      const view = asRecord(result.data)
      if (!view) throw new Error('需求详情缺少数据')
      expect(view['admission']).toEqual({
        decision: 'admit',
        code: 'admitted',
        reason: '可信来源与需求说明齐备',
        createdAt: '2026-10-31T01:00:00.000Z',
      })
      expect(view['commit']).toEqual({
        commitSha: 'abcdef1234567890',
        commitMessage: 'feat: 受控提交',
        files: ['packages/forgeloop/src/a.ts'],
        committedAt: '2026-10-31T02:00:00.000Z',
      })
    } finally {
      runtime.close()
    }
  })

  it('serves admission and commit from the authenticated board detail route', async () => {
    seedRequirement('req-full-route')
    seedAdmission('req-full-route')
    seedCommit('req-full-route')
    const host = fakeHost()
    start(host)
    try {
      expect(host.routes).toHaveLength(1)
      const body = await fetchDetail(onlyRoute(host), 'req-full-route')
      expect(body.ok).toBe(true)
      expect(body.value['admission']).toEqual({
        decision: 'admit',
        code: 'admitted',
        reason: '可信来源与需求说明齐备',
        createdAt: '2026-10-31T01:00:00.000Z',
      })
      expect(body.value['commit']).toEqual({
        commitSha: 'abcdef1234567890',
        commitMessage: 'feat: 受控提交',
        files: ['packages/forgeloop/src/a.ts'],
        committedAt: '2026-10-31T02:00:00.000Z',
      })
      expectReadOnly(body.value)
    } finally {
      await host.cleanup()
    }
  })

  it('serves an old requirement detail with null evidence and no error twice', async () => {
    seedRequirement('req-old-route')
    const host = fakeHost()
    start(host)
    try {
      const first = await fetchDetail(onlyRoute(host), 'req-old-route')
      expect(first.ok).toBe(true)
      expect(first.value).toHaveProperty('admission', null)
      expect(first.value).toHaveProperty('commit', null)
      expectReadOnly(first.value)

      const second = await fetchDetail(onlyRoute(host), 'req-old-route')
      expect(second.ok).toBe(true)
      expect(second.value).toHaveProperty('admission', null)
      expect(second.value).toHaveProperty('commit', null)

      withRepository((repository) => {
        const requirement = requirementOf(repository, 'req-old-route')
        expect(requirement.status).toBe('analysis_pending')
        expect(requirement.versions).toHaveLength(1)
        expect(repository.admissionsFor('req-old-route')).toEqual([])
        expect(repository.commitsFor('req-old-route')).toEqual([])
        expect(repository.requestsFor('req-old-route')).toEqual([])
      })
    } finally {
      await host.cleanup()
    }
  })
})

describe('stage activity projection', () => {
  function seedAttempt(reqId: string, attempt: number): void {
    withRepository((repository) => {
      repository.recordAnalysisAttempt({
        reqId,
        requirementVersion: 1,
        attempt,
        kind: 'initial',
        outcome: 'failed',
        detail: '模型未返回结构化结论',
        model: 'fake-model',
        promptVersion: 'analysis-v5',
        transcriptPath: join(dir, `analysis-${attempt}.jsonl`),
        toolCalls: ['forgeloop_read_project_doc'],
        createdAt: `2026-10-31T00:0${attempt}:00.000Z`,
      })
    })
  }

  function seedVerification(reqId: string): void {
    withRepository((repository) => {
      repository.recordVerification({
        requirementId: reqId,
        planVersion: 1,
        candidateSha256: 'c'.repeat(64),
        requirementVersion: 1,
        workspaceSha256: 'w'.repeat(64),
        verdict: 'block',
        reportJson: '{"verdict":"block"}',
        reportPath: join(dir, 'verification.json'),
        reportSha256: 'r'.repeat(64),
        evidenceDir: join(dir, 'evidence'),
        sessionId: 'session-verify',
        verifiedAt: '2026-10-31T00:10:00.000Z',
        failureKind: 'test_error',
        blocking: ['测试方案生成失败'],
      })
    })
  }

  it('exposes the public facts of product and verification attempts', () => {
    seedRequirement('req-stage')
    seedAttempt('req-stage', 1)
    seedVerification('req-stage')
    withRepository((repository) => {
      const extras = requirementDetailExtras(repository, 'req-stage')
      expect(extras.analysisActivity).toEqual([
        {
          requirementVersion: 1,
          attempt: 1,
          kind: 'initial',
          outcome: 'failed',
          detail: '模型未返回结构化结论',
          model: 'fake-model',
          toolCalls: ['forgeloop_read_project_doc'],
          createdAt: '2026-10-31T00:01:00.000Z',
        },
      ])
      expect(extras.verificationActivity).toHaveLength(1)
      expect(extras.verificationActivity[0]).toMatchObject({
        attemptNumber: 1,
        planVersion: 1,
        candidateSha256: 'c'.repeat(64),
        verdict: 'block',
        failureKind: 'test_error',
        blocking: ['测试方案生成失败'],
        sessionId: 'session-verify',
        verifiedAt: '2026-10-31T00:10:00.000Z',
      })
    })
  })

  it('keeps only the latest activity and leaves a requirement without attempts empty', () => {
    seedRequirement('req-many')
    seedRequirement('req-empty')
    for (let attempt = 1; attempt <= STAGE_ACTIVITY_LIMIT + 5; attempt += 1) {
      seedAttempt('req-many', attempt)
    }
    withRepository((repository) => {
      const extras = requirementDetailExtras(repository, 'req-many')
      expect(extras.analysisActivity).toHaveLength(STAGE_ACTIVITY_LIMIT)
      expect(extras.analysisActivity[0]?.attempt).toBe(6)
      expect(extras.analysisActivity.at(-1)?.attempt).toBe(STAGE_ACTIVITY_LIMIT + 5)

      const empty = requirementDetailExtras(repository, 'req-empty')
      expect(empty.analysisActivity).toEqual([])
      expect(empty.verificationActivity).toEqual([])
    })
  })
})
