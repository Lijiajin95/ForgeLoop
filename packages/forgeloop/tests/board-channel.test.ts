import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { apply } from '../src/index.js'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { sha256OfText } from '../src/domain/delivery.js'
import {
  arrayFieldOf,
  fieldOf,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.js'
import { asyncResult } from './support/runtime.js'

/**
 * 插件装配测试：用假宿主验证 apply 真的把只读看板挂到 Connection 的认证 Fetch 路由上。
 * 这里不启动 DSH，也不访问浏览器；它固定的是 Web 页面的宿主半接线：
 * 路由路径、方法、请求体模式与应答形状。
 */

interface RegisteredRoute {
  path: string
  methods: string[]
  requestBody: string
  fetch: (request: Request) => Promise<Response>
}

type Disposer = () => unknown

function disposerOf(run: () => unknown): Disposer {
  const result = run()
  if (typeof result !== 'function') throw new Error('effect 未返回释放函数')
  return () => {
    const disposed: unknown = Reflect.apply(result, undefined, [])
    return disposed
  }
}

async function jsonBodyOf(response: Response): Promise<Record<string, unknown>> {
  return recordOf(await response.json(), '看板应答')
}

function valueOf(body: Record<string, unknown>): Record<string, unknown> {
  return recordFieldOf(body, 'value')
}

function deepFieldOf(value: unknown, ...keys: string[]): unknown {
  return keys.reduce<unknown>((current, key) => fieldOf(current, key), value)
}

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-route-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function fakeAgent(text: string) {
  return {
    create: () =>
      asyncResult(() => ({
        agent: {
          id: 'session-fake-agent',
          session: {
            seq: 2,
            inheritedEventCount: 0,
            snapshotEvents: (fromSeq: number, toSeqExclusive: number) =>
              [
                {
                  type: 'assistant/message',
                  seq: 1,
                  time: 0,
                  data: { message: { role: 'assistant', content: [{ type: 'text', text }] } },
                },
                { type: 'turn/end', seq: 2, time: 0, data: { reason: { kind: 'completed' } } },
              ].slice(fromSeq, toSeqExclusive),
          },
          followup: () => undefined,
          whenIdle: () => asyncResult(() => undefined),
          cancel: () => undefined,
        },
        dispose: () => asyncResult(() => undefined),
      })),
  }
}

function fakeHost(options: { withFetch?: boolean; agentText?: string } = {}) {
  const routes: RegisteredRoute[] = []
  let injected = false
  let disposed = false
  let cleanup: (() => unknown) | undefined
  const ctx = {
    agents: options.agentText === undefined ? {} : fakeAgent(options.agentText),
    agentLoop: {},
    tools: { register: () => () => {} },
    effect(callback: () => unknown) {
      cleanup = disposerOf(callback)
      return () => {}
    },
    inject(dependencies: string[], callback: (scope: unknown) => void) {
      injected = true
      expect(dependencies).toEqual(['connection'])
      callback({
        connection:
          options.withFetch === false
            ? {}
            : {
                fetch: {
                  register: (route: RegisteredRoute) => {
                    routes.push(route)
                    return () =>
                      asyncResult(() => {
                        disposed = true
                      })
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
  return {
    ctx,
    routes,
    injected: () => injected,
    disposed: () => disposed,
    cleanup: () => cleanup?.(),
  }
}

function start(host: ReturnType<typeof fakeHost>) {
  apply(host.ctx, {
    recordsRoot: join(dir, '.forgeloop'),
    project: 'testproj',
    projectPath: dir,
    agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
  })
}

function seedRequirement(reqId: string): void {
  const database = Database.open(join(dir, '.forgeloop', 'projects', 'testproj', 'records.sqlite'))
  const repository = new Repository(database)
  repository.submit({
    reqId,
    project: 'testproj',
    text: '看板需求详情',
    submittedBy: 'owner',
    source: 'test',
    now: '2026-10-23T00:00:00.000Z',
  })
  repository.close()
}

function post(body: string): Request {
  return new Request('http://127.0.0.1:1234/api/forgeloop/board', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
}

/** 计划评审通过是批准的硬门禁：路由测试必须先写入可核对的评审证据。 */
function seedPlanReview(repository: Repository, reqId: string, planVersion = 1): void {
  const stored = requireValue(repository.taskPlan(reqId, planVersion))
  const planSha256 = sha256OfText(JSON.stringify(stored))
  const review = {
    kind: 'plan-review',
    reqId,
    planVersion,
    requirementVersion: stored.requirementVersion,
    planSha256,
    verdict: 'pass',
    blocking: [],
    findings: [],
    summary: '任务包可进入实现',
    verification_plan: [
      {
        scenario: 'a 先改文档',
        acceptance_criterion: 'a 完成',
        method: '在独立候选上执行正式测试',
        required: true,
      },
    ],
    sessionId: 'session-plan-review',
    at: '2026-10-23T00:00:02.000Z',
  }
  const reportJson = `${JSON.stringify(review, null, 2)}\n`
  const reportPath = join(dir, 'reviews', reqId, `v${planVersion}`, 'plan', 'plan-review.json')
  mkdirSync(join(dir, 'reviews', reqId, `v${planVersion}`, 'plan'), { recursive: true })
  writeFileSync(reportPath, reportJson, 'utf8')
  repository.recordPlanReview({
    requirementId: reqId,
    planVersion,
    requirementVersion: stored.requirementVersion,
    planSha256,
    verdict: 'pass',
    reportJson,
    reportPath,
    reportSha256: sha256OfText(reportJson),
    sessionId: review.sessionId,
    reviewedAt: review.at,
  })
}

function seedWorkbenchDetail(reqId: string): void {
  seedRequirement(reqId)
  const database = Database.open(join(dir, '.forgeloop', 'projects', 'testproj', 'records.sqlite'))
  const repository = new Repository(database)
  repository.recordTaskPlan({
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: 'testproj',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-29T00:00:00.000Z',
    technicalSolution: {
      summary: '把工作台拆成总览与记录视图',
      approach: ['服务端提供事实', '客户端只渲染'],
      risks: [],
    },
    tasks: [
      {
        taskId: 'a',
        goal: '先做导航',
        files: ['docs/a.md'],
        acceptance: '导航可切换',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
      {
        taskId: 'b',
        goal: '再补测试',
        files: ['docs/b.md'],
        acceptance: '测试通过',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['a'],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  })
  repository.recordPlanApproval({
    requirementId: reqId,
    planVersion: 1,
    approvedBy: 'owner',
    approvedAt: '2026-10-29T00:00:01.000Z',
    source: 'test',
  })
  seedPlanReview(repository, reqId, 1)
  repository.setStatus(reqId, 'plan_proposed')
  repository.close()
}

function seedRetryFixture(reqId: string): void {
  seedRequirement(reqId)
  const database = Database.open(join(dir, '.forgeloop', 'projects', 'testproj', 'records.sqlite'))
  const repository = new Repository(database)
  repository.recordTaskPlan({
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: 'testproj',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-29T00:00:00.000Z',
    tasks: [
      {
        taskId: 'a',
        goal: '先改文档',
        files: ['docs/a.md'],
        acceptance: 'a 完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
      {
        taskId: 'b',
        goal: '再补测试',
        files: ['docs/b.md'],
        acceptance: 'b 完成',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['a'],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  })
  repository.recordPlanApproval({
    requirementId: reqId,
    planVersion: 1,
    approvedBy: 'owner',
    approvedAt: '2026-10-29T00:00:01.000Z',
    source: 'test',
  })
  repository.setStatus(reqId, 'blocked', '开发回合被停止')
  repository.recordTaskRun({
    requirementId: reqId,
    planVersion: 1,
    taskId: 'a',
    state: 'failed',
    reason: '正式测试失败（退出码 1）',
    executedSeconds: 1,
    updatedAt: '2026-10-29T00:00:02.000Z',
  })
  repository.recordFailureRound(reqId, {
    roundId: 'a-a1',
    stage: 'formal_test',
    summary: '正式测试退出码 1',
    occurredAt: '2026-10-29T00:00:03.000Z',
  })
  repository.close()
}

function seedExecutionFixture(reqId: string): void {
  seedRequirement(reqId)
  const database = Database.open(join(dir, '.forgeloop', 'projects', 'testproj', 'records.sqlite'))
  const repository = new Repository(database)
  repository.recordTaskPlan({
    taskPlanId: `plan-${reqId}-1`,
    requirementId: reqId,
    project: 'testproj',
    planVersion: 1,
    requirementVersion: 1,
    createdAt: '2026-10-29T00:00:00.000Z',
    tasks: [
      {
        taskId: 'a',
        goal: '实现执行过程',
        files: ['docs/a.md'],
        acceptance: '事件可回放',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: [],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
      {
        taskId: 'b',
        goal: '没有执行的后续任务',
        files: ['docs/b.md'],
        acceptance: '保持未开始',
        testCommand: ['node', '-e', 'process.exit(0)'],
        dependsOn: ['a'],
        limits: { limitSeconds: 60, maxFailureRounds: 3 },
        authorizationSource: '',
      },
    ],
  })
  repository.recordTaskRun({
    requirementId: reqId,
    planVersion: 1,
    taskId: 'a',
    state: 'delivered',
    reason: '',
    executedSeconds: 2,
    updatedAt: '2026-10-29T00:00:05.000Z',
  })
  repository.recordEvidence({
    requirementId: reqId,
    planVersion: 1,
    taskId: 'a',
    baselineCommit: 'base',
    workspacePath: '/tmp/workspace',
    candidatePath: '/tmp/candidate.diff',
    testLogPath: '/tmp/formal-test.log',
    reviewPath: '/tmp/review.json',
    devSession: 'session-dev-real',
    reviewSession: 'session-review-real',
    recordedAt: '2026-10-29T00:00:06.000Z',
  })
  repository.close()
  const taskDir = join(dir, '.forgeloop', 'projects', 'testproj', 'evidence', reqId, 'v1', 'a')
  mkdirSync(taskDir, { recursive: true })
  writeFileSync(
    join(taskDir, 'dev.jsonl'),
    [
      JSON.stringify({
        type: 'user/message',
        seq: 1,
        time: 1000,
        data: { content: [{ type: 'text', text: '任务输入' }] },
      }),
      JSON.stringify({
        type: 'assistant/message',
        seq: 2,
        time: 2000,
        data: {
          message: {
            content: [
              { type: 'reasoning', text: '隐藏推理' },
              { type: 'text', text: '公开消息' },
            ],
          },
        },
      }),
      JSON.stringify({
        type: 'tool/call',
        seq: 3,
        time: 2100,
        data: { callId: 'call-1', name: 'bash', arguments: '{}' },
      }),
      JSON.stringify({
        type: 'tool/result',
        seq: 4,
        time: 2200,
        data: {
          toolCallId: 'call-1',
          message: { content: [{ type: 'text', text: 'ok' }], isError: false },
        },
      }),
      JSON.stringify({ type: 'step/start', seq: 5, time: 2300, data: {} }),
      JSON.stringify({
        type: 'session-log-deepseek/delivery-accepted',
        seq: 6,
        time: 2400,
        data: { sessionId: 'session-dev-real' },
      }),
    ].join('\n'),
  )
  writeFileSync(
    join(taskDir, 'formal-test.log'),
    'command: "npm" "run" "check"\nstarted: 2026-10-29T00:00:03.000Z\nduration_ms: 1000\ntimed_out: false\naborted: false\nexit_code: 0\n',
  )
  writeFileSync(join(taskDir, 'review.json'), JSON.stringify({ verdict: 'pass', summary: '通过' }))
}

describe('web board host wiring', () => {
  it('registers an authenticated POST route for the read-only board', async () => {
    const host = fakeHost()
    start(host)
    expect(host.injected()).toBe(true)
    expect(host.routes).toHaveLength(1)
    const route = requireValue(host.routes[0])
    expect(route.path).toBe('/api/forgeloop/board')
    expect(route.methods).toEqual(['POST'])
    expect(route.requestBody).toBe('buffered')

    const response = await route.fetch(post(JSON.stringify({ endpoint: 'board' })))
    expect(response.status).toBe(200)
    const payload = await jsonBodyOf(response)
    expect(payload['ok']).toBe(true)
    const boardValue = valueOf(payload)
    expect(boardValue['project']).toBe('testproj')
    expect(boardValue['requirements']).toEqual([])
    expect(boardValue['tasks']).toEqual([])
    expect(boardValue['issues']).toEqual([])

    await host.cleanup()
  })

  it('answers only the board endpoint and rejects other bodies explicitly', async () => {
    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])

    const unknown = await route.fetch(post(JSON.stringify({ endpoint: 'nope' })))
    expect(unknown.status).toBe(404)
    const unknownBody = await jsonBodyOf(unknown)
    expect(unknownBody['ok']).toBe(false)
    expect(deepFieldOf(unknownBody, 'error', 'code')).toBe('not_found')

    const malformed = await route.fetch(post('not json'))
    expect(malformed.status).toBe(400)
    const malformedBody = await jsonBodyOf(malformed)
    expect(deepFieldOf(malformedBody, 'error', 'code')).toBe('bad_request')

    await host.cleanup()
  })

  it('serves one requirement detail and rejects unknown identities', async () => {
    seedRequirement('req-detail-1')
    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])

    const found = await route.fetch(
      post(JSON.stringify({ endpoint: 'detail', reqId: 'req-detail-1' })),
    )
    expect(found.status).toBe(200)
    const foundBody = await jsonBodyOf(found)
    expect(foundBody['ok']).toBe(true)
    const foundValue = valueOf(foundBody)
    expect(foundValue['reqId']).toBe('req-detail-1')
    expect(foundValue['status']).toBe('analysis_pending')
    expect(foundValue['analysis']).toBeNull()
    const foundData = recordOf(foundValue['data'])
    expect(foundData['reqId']).toBe('req-detail-1')
    expect(foundData['status']).toBe('analysis_pending')
    expect(Array.isArray(foundData['versions'])).toBe(true)
    expect(foundData['analysis']).toBeNull()

    const badTask = await route.fetch(
      post(JSON.stringify({ endpoint: 'task', reqId: 'req-detail-1' })),
    )
    expect(badTask.status).toBe(400)
    const missingTask = await route.fetch(
      post(JSON.stringify({ endpoint: 'task', reqId: 'req-detail-1', taskId: 'a' })),
    )
    expect(missingTask.status).toBe(404)

    const missingId = await route.fetch(post(JSON.stringify({ endpoint: 'detail' })))
    expect(missingId.status).toBe(400)

    const unknown = await route.fetch(
      post(JSON.stringify({ endpoint: 'detail', reqId: 'req-nope' })),
    )
    expect(unknown.status).toBe(404)

    await host.cleanup()
  })

  it('wires acceptance and stop actions with explicit validation', async () => {
    seedRequirement('req-stop-1')
    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])

    const badAccept = await route.fetch(post(JSON.stringify({ endpoint: 'accept' })))
    expect(badAccept.status).toBe(400)
    const missingAccept = await route.fetch(
      post(JSON.stringify({ endpoint: 'accept', reqId: 'req-stop-1' })),
    )
    expect(missingAccept.status).toBe(409)

    const badStop = await route.fetch(post(JSON.stringify({ endpoint: 'stop' })))
    expect(badStop.status).toBe(400)
    const stopped = await route.fetch(
      post(JSON.stringify({ endpoint: 'stop', reqId: 'req-stop-1', reason: '测试停止' })),
    )
    expect(stopped.status).toBe(200)
    const stoppedBody = await jsonBodyOf(stopped)
    expect(stoppedBody['ok']).toBe(true)
    expect(valueOf(stoppedBody)['aborted']).toBe(0)
    await host.cleanup()
  })

  it('cancels a requirement from the interactive board', async () => {
    seedRequirement('req-cancel-1')
    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])

    const bad = await route.fetch(post(JSON.stringify({ endpoint: 'cancel' })))
    expect(bad.status).toBe(400)

    const cancelled = await route.fetch(
      post(JSON.stringify({ endpoint: 'cancel', reqId: 'req-cancel-1', reason: '误提交' })),
    )
    expect(cancelled.status).toBe(200)
    const body = await jsonBodyOf(cancelled)
    expect(body['ok']).toBe(true)

    const detail = await route.fetch(
      post(JSON.stringify({ endpoint: 'detail', reqId: 'req-cancel-1' })),
    )
    const detailBody = await jsonBodyOf(detail)
    expect(valueOf(detailBody)['status']).toBe('cancelled')
    await host.cleanup()
  })

  it('serves search, bounded limits and a rich requirement detail for the workbench', async () => {
    const reqId = 'req-ui-detail'
    seedWorkbenchDetail(reqId)

    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])

    const matched = await route.fetch(post(JSON.stringify({ endpoint: 'board', query: '工作台' })))
    expect(matched.status).toBe(200)
    const matchedBody = await jsonBodyOf(matched)
    expect(valueOf(matchedBody)['query']).toBe('工作台')
    const matchedRequirements = arrayFieldOf(valueOf(matchedBody), 'requirements')
    expect(matchedRequirements.map((item) => stringFieldOf(item, 'reqId'))).toEqual([reqId])
    expect(arrayFieldOf(requireValue(matchedRequirements[0]), 'actions')).toEqual(['cancel'])

    const none = await route.fetch(
      post(JSON.stringify({ endpoint: 'board', query: '没有任何匹配' })),
    )
    const noneBody = await jsonBodyOf(none)
    expect(valueOf(noneBody)['requirements']).toEqual([])

    const badLimit = await route.fetch(post(JSON.stringify({ endpoint: 'board', limit: 0 })))
    expect(badLimit.status).toBe(400)
    const badQuery = await route.fetch(post(JSON.stringify({ endpoint: 'board', query: 42 })))
    expect(badQuery.status).toBe(400)

    const detail = await route.fetch(post(JSON.stringify({ endpoint: 'detail', reqId })))
    expect(detail.status).toBe(200)
    const detailBody = await jsonBodyOf(detail)
    expect(deepFieldOf(detailBody, 'value', 'latestPlan', 'tasks')).toHaveLength(2)
    expect(
      deepFieldOf(detailBody, 'value', 'latestPlan', 'technicalSolution', 'summary'),
    ).toContain('工作台')
    expect(valueOf(detailBody)['artifacts']).toEqual([])
    expect(valueOf(detailBody)['progress']).toMatchObject({ total: 2, delivered: 0 })
    expect(deepFieldOf(detailBody, 'value', 'acceptanceRecord', 'accepted_by')).toBe('')
    // 详情页必须能看到实现前评审结论；没有独立测试时明确为空，而不是伪造“已通过”。
    expect(valueOf(detailBody)['planReview']).toMatchObject({ verdict: 'pass' })
    expect(valueOf(detailBody)['verification']).toBeNull()
    await host.cleanup()
  })

  it('retries a failed task without a recovery confirmation', async () => {
    const reqId = 'req-retry-1'
    seedRetryFixture(reqId)

    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])

    const malformed = await route.fetch(post(JSON.stringify({ endpoint: 'retry', reqId })))
    expect(malformed.status).toBe(400)

    const retried = await route.fetch(
      post(
        JSON.stringify({
          endpoint: 'retry',
          reqId,
          planVersion: 1,
          taskId: 'a',
          sessionId: 'session-retry',
        }),
      ),
    )
    const rawBody = await retried.clone().text()
    if (retried.status !== 200) throw new Error(`status ${retried.status}: ${rawBody}`)
    const retriedBody = await jsonBodyOf(retried)
    expect(retriedBody['ok']).toBe(true)
    expect(valueOf(retriedBody)['requestId']).toMatch(/^rq-/)

    const detail = await route.fetch(post(JSON.stringify({ endpoint: 'detail', reqId })))
    const detailBody = await jsonBodyOf(detail)
    const pendingRequests = arrayFieldOf(valueOf(detailBody), 'pendingRequests')
    expect(pendingRequests.map((request) => stringFieldOf(request, 'action'))).toEqual(['advance'])
    await host.cleanup()
  })

  it('serves the task public execution process with real session and evidence identities', async () => {
    const reqId = 'req-execution-1'
    seedExecutionFixture(reqId)

    const host = fakeHost()
    start(host)
    const route = requireValue(host.routes[0])
    const response = await route.fetch(
      post(
        JSON.stringify({
          endpoint: 'execution',
          reqId,
          taskId: 'a',
          planVersion: 1,
          offset: 0,
          limit: 1,
        }),
      ),
    )
    expect(response.status).toBe(200)
    const payload = await jsonBodyOf(response)
    expect(valueOf(payload)['session']).toMatchObject({
      dev: 'session-dev-real',
      review: 'session-review-real',
    })
    expect(valueOf(payload)['total']).toBe(3)
    expect(valueOf(payload)['truncated']).toBe(true)
    expect(valueOf(payload)['stepCount']).toBe(1)
    expect(arrayFieldOf(valueOf(payload), 'events')).toHaveLength(1)
    expect(JSON.stringify(payload)).not.toContain('隐藏推理')
    expect(requireValue(arrayFieldOf(valueOf(payload), 'attempts')[0])).toMatchObject({
      sessionId: 'session-dev-real',
      available: true,
    })
    expect(valueOf(payload)['test']).toMatchObject({ exitCode: 0, available: true })
    expect(deepFieldOf(payload, 'value', 'review', 'verdict')).toBe('pass')

    const database2 = Database.open(
      join(dir, '.forgeloop', 'projects', 'testproj', 'records.sqlite'),
    )
    const repository2 = new Repository(database2)
    repository2.recordFailureRound(reqId, {
      roundId: 'a-old',
      stage: 'formal_test',
      summary: '旧失败',
      occurredAt: '2026-10-29T00:00:07.000Z',
    })
    repository2.close()
    const history = await route.fetch(
      post(JSON.stringify({ endpoint: 'execution', reqId, taskId: 'a', planVersion: 1 })),
    )
    const historyBody = await jsonBodyOf(history)
    const historyAttempts = arrayFieldOf(valueOf(historyBody), 'attempts')
    expect(historyAttempts).toHaveLength(2)
    expect(requireValue(historyAttempts[1])).toMatchObject({ available: false })

    const empty = await route.fetch(
      post(JSON.stringify({ endpoint: 'execution', reqId, taskId: 'b', planVersion: 1 })),
    )
    const emptyBody = await jsonBodyOf(empty)
    expect(empty.status).toBe(200)
    expect(valueOf(emptyBody)['total']).toBe(0)
    expect(requireValue(arrayFieldOf(valueOf(emptyBody), 'attempts')[0])).toMatchObject({
      available: false,
    })
    expect(valueOf(emptyBody)['reason']).toContain('没有找到')
    await host.cleanup()
  })

  it('stays inert in profiles without a browser Fetch registry', async () => {
    const host = fakeHost({ withFetch: false })
    start(host)
    expect(host.injected()).toBe(true)
    expect(host.routes).toEqual([])
    await host.cleanup()
  })
})
