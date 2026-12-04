import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { parseAnalysisDraft } from '../src/domain/requirement.js'
import { malformedFailureOf } from '../src/domain/errors.js'
import { parsePrototypePlan } from '../src/domain/spec.js'
import { ANALYSIS_FAILED, SPECIFIED } from '../src/domain/status.js'
import { autoRetryDelayMs } from '../src/domain/auto-retry.js'
import { ANALYSIS_PROMPT_VERSION, MAX_AUTO_ANALYSIS_RETRIES } from '../src/domain/analysis.js'
import type { AgentRunRequest, AgentRunResult } from '../src/runtime/agent-runner.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, parseJsonRecord, requireValue, stringFieldOf } from './support/runtime.js'

const roots: string[] = []
const runtimes: ForgeLoopRuntime[] = []
afterEach(() => {
  for (const active of runtimes.splice(0)) active.close()
  for (const root of roots.splice(0))
    rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function requirementPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = parseJsonRecord(
    structuredSpecOf({
      goal: '门店订单列表支持按状态筛选',
      scenarios: ['店长打开订单列表按状态筛选'],
      acceptance_criteria: ['筛选后只显示匹配状态的订单'],
      clarifications: [],
    }),
  )
  return { ...base, ...overrides }
}

function problemPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    input_kind: 'problem',
    goal: '看板刷新后筛选条件丢失',
    problem: {
      phenomenon: '刷新后筛选条件丢失',
      impact: '店长需要重复筛选',
      repro: '暂无',
      fix_criteria: '刷新后仍按当前筛选条件展示',
      observation: '看板筛选条',
    },
    acceptance_criteria: ['刷新后仍按当前筛选条件展示'],
    clarifications: [],
    ...overrides,
  }
}

function failureOf(run: () => unknown): { code: string; path: string; message: string } | null {
  try {
    run()
  } catch (error) {
    return malformedFailureOf(error)
  }
  return null
}

describe('analysis input contract', () => {
  it('treats an empty problem block on a requirement as absent', () => {
    expect(parseAnalysisDraft(requirementPayload({ problem: {} })).problem).toBeUndefined()
    expect(
      parseAnalysisDraft(
        requirementPayload({
          problem: { phenomenon: '', impact: '', repro: '', fix_criteria: '', observation: '' },
        }),
      ).problem,
    ).toBeUndefined()
  })

  it('rejects real problem content or unknown fields on a requirement', () => {
    expect(
      failureOf(() => parseAnalysisDraft(requirementPayload({ problem: { phenomenon: '现象' } }))),
    ).toMatchObject({ code: 'problem.unexpected', path: 'problem' })
    expect(
      failureOf(() =>
        parseAnalysisDraft(
          requirementPayload({ problem: { phenomenon: '现象', fix_criteria: '判据', extra: 'x' } }),
        ),
      ),
    ).toMatchObject({ code: 'problem.unknown_field', path: 'problem.extra' })
  })

  it('requires phenomenon and repair criteria on problem inputs', () => {
    expect(
      failureOf(() => parseAnalysisDraft(problemPayload({ problem: undefined }))),
    ).toMatchObject({
      code: 'problem.missing',
      path: 'problem',
    })
    expect(failureOf(() => parseAnalysisDraft(problemPayload({ problem: {} })))).toMatchObject({
      code: 'problem.missing',
    })
    expect(
      failureOf(() => parseAnalysisDraft(problemPayload({ problem: { phenomenon: '现象' } }))),
    ).toMatchObject({ code: 'problem.fix_criteria.missing', path: 'problem.fix_criteria' })
    expect(
      failureOf(() => parseAnalysisDraft(problemPayload({ problem: { fix_criteria: '判据' } }))),
    ).toMatchObject({ code: 'problem.phenomenon.missing', path: 'problem.phenomenon' })

    const accepted = parseAnalysisDraft(problemPayload())
    expect(accepted.problem?.phenomenon).toBe('刷新后筛选条件丢失')
    expect(accepted.problem?.fixCriteria).toBe('刷新后仍按当前筛选条件展示')
  })

  it('checks prototype states and reads historical camelCase samples', () => {
    expect(parsePrototypePlan({})).toBeUndefined()
    expect(
      failureOf(() => parsePrototypePlan({ kind: 'static', status: 'pending', locator: '' })),
    ).toMatchObject({ code: 'prototype.locator.missing', path: 'prototype.locator' })
    expect(
      failureOf(() =>
        parsePrototypePlan({
          kind: 'static',
          status: 'executed',
          locator: 'docs/product/design.md#2',
          executed_samples: [],
          observed: '已演练',
        }),
      ),
    ).toMatchObject({ code: 'prototype.evidence.missing', path: 'prototype.executed_samples' })
    expect(
      failureOf(() =>
        parsePrototypePlan({ kind: 'static', status: 'pending', locator: 'docs/x.md', other: 1 }),
      ),
    ).toMatchObject({ code: 'prototype.unknown_field', path: 'prototype.other' })

    expect(
      parsePrototypePlan({
        kind: 'static',
        status: 'pending',
        locator: 'docs/product/design.md#2',
        executed_samples: [],
      })?.executedSamples,
    ).toEqual([])
    expect(
      parsePrototypePlan({
        kind: 'static',
        status: 'executed',
        locator: 'docs/product/design.md#2',
        executedSamples: ['SMP-1'],
        observed: '已演练',
      })?.executedSamples,
    ).toEqual(['SMP-1'])
  })
})

interface Script {
  status: 'completed' | 'error'
  text: string
  reason: string
}

let project = ''
let runtime: ForgeLoopRuntime
const calls: AgentRunRequest[] = []
let next: Script
let clockMs = Date.parse('2026-11-30T00:00:00.000Z')

const ANALYSIS = structuredSpecOf({
  goal: '门店订单列表支持按状态筛选',
  scenarios: ['店长打开订单列表按状态筛选'],
  acceptance_criteria: ['筛选后只显示匹配状态的订单'],
  clarifications: [],
})

function makeRuntime(): ForgeLoopRuntime {
  project = mkdtempSync(join(tmpdir(), 'forgeloop-analysis-feedback-'))
  roots.push(project)
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: project,
      recordsRoot: join(project, '.forgeloop'),
      owner: 'owner',
      pollSeconds: 1,
      autoAdvance: false,
      agent: { provider: 'fake', model: 'fake-model', timeoutSeconds: 30 },
    },
    project,
  )
  const runner: AgentLike = {
    run(request: AgentRunRequest): Promise<AgentRunResult> {
      return asyncResult(() => {
        calls.push(request)
        return {
          status: next.status,
          text: withPromptRequirementSource(request.prompt, next.text),
          sessionId: 'session-fake-product',
          reason: next.reason,
          transcriptPath: request.transcriptPath,
          durationMs: 1,
          toolCalls: [],
        }
      })
    },
  }
  const instance = new ForgeLoopRuntime({ ctx: {}, config, runner, now: () => new Date(clockMs) })
  runtimes.push(instance)
  return instance
}

function script(text: string, overrides: Partial<Script> = {}): Script {
  return { status: 'completed', text, reason: '', ...overrides }
}

function submit(): string {
  const submitted = runtime.submit({
    text: '门店订单列表支持按状态筛选',
    by: 'owner',
    source: 'test:source',
    analyze: false,
  })
  expect(submitted.ok, submitted.message).toBe(true)
  return stringFieldOf(submitted.data, 'reqId')
}

async function drain(reqId: string) {
  const now = new Date(clockMs).toISOString()
  const claimed = runtime.repo.claimNextRequest('test-owner', now)
  expect(claimed, '应当有一条排队请求').not.toBeNull()
  expect(requireValue(claimed).reqId).toBe(reqId)
  const outcome = await runtime.executeRequest(requireValue(claimed), new AbortController().signal)
  runtime.repo.resolveRequest(requireValue(claimed).requestId, outcome.state, outcome.detail, now)
  return outcome
}

function advance(ms: number): void {
  clockMs += ms
}

describe('analysis failure handling', () => {
  it('records a structural failure, corrects once, and stops automatic queueing', async () => {
    runtime = makeRuntime()
    next = script('{"goal":""}')
    const reqId = submit()
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok).toBe(false)
    expect(calls).toHaveLength(2)
    expect(calls[1]?.prompt).toContain('上一次输出未通过结构校验')
    expect(calls[1]?.prompt).toContain('code=')
    expect(calls[1]?.prompt).toContain('分析缺少非空目标')

    const attempts = runtime.repo.analysisAttempts(reqId)
    expect(attempts).toHaveLength(2)
    expect(attempts.map((attempt) => attempt.failureKind)).toEqual(['structural', 'structural'])
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(ANALYSIS_FAILED)
    const view = runtime.statusBoard().requirements.find((item) => item.reqId === reqId)
    expect(view?.actions).toContain('retry-analysis')

    advance(6 * 60 * 60 * 1000)
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    expect(calls).toHaveLength(2)
  })

  it('spends at most the remaining automatic budget on one run', async () => {
    runtime = makeRuntime()
    next = script('', { status: 'error', reason: '模型超时' })
    const reqId = submit()
    await runtime.analyzeRequirement(reqId)

    for (let index = 0; index < MAX_AUTO_ANALYSIS_RETRIES - 1; index += 1) {
      runtime.repo.recordAnalysisAttempt({
        reqId,
        requirementVersion: 1,
        attempt: index + 2,
        kind: 'auto',
        outcome: 'failed',
        detail: '模型调用未完成：模型超时',
        model: 'fake-model',
        promptVersion: ANALYSIS_PROMPT_VERSION,
        transcriptPath: join(project, 'sessions', `seeded-${index}.jsonl`),
        toolCalls: [],
        failureKind: 'transient',
        failureCode: '',
        createdAt: new Date(clockMs - 60_000).toISOString(),
      })
    }
    advance(60 * 60 * 1000)
    next = script('{"goal":""}')
    expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])
    const callsBefore = calls.length
    const outcome = await drain(reqId)
    expect(outcome.state).toBe('failed')
    expect(calls.length - callsBefore).toBe(1)
    const attempts = runtime.repo.analysisAttempts(reqId)
    expect(attempts).toHaveLength(MAX_AUTO_ANALYSIS_RETRIES + 1)
    expect(attempts.at(-1)).toMatchObject({ kind: 'auto', failureKind: 'structural' })
    advance(6 * 60 * 60 * 1000)
    expect(runtime.analysisQueue.autoRetry()).toEqual([])
  })

  it('recovers a transient failure through a backed-off automatic retry', async () => {
    runtime = makeRuntime()
    next = script('', { status: 'error', reason: '模型超时' })
    const reqId = submit()
    const failed = await runtime.analyzeRequirement(reqId)
    expect(failed.ok).toBe(false)
    expect(runtime.repo.analysisAttempts(reqId)[0]?.failureKind).toBe('transient')

    expect(runtime.analysisQueue.autoRetry()).toEqual([])
    advance(autoRetryDelayMs(0))
    expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])

    next = script(ANALYSIS)
    const outcome = await drain(reqId)
    expect(outcome.state, outcome.detail).toBe('done')
    expect(runtime.repo.getRequirement(reqId)?.status).toBe(SPECIFIED)
    const attempts = runtime.repo.analysisAttempts(reqId)
    expect(attempts.map((attempt) => attempt.kind)).toEqual(['initial', 'auto'])
    expect(attempts.at(-1)).toMatchObject({ outcome: 'done', failureKind: '' })
  })
})

describe('analysis persistence round-trip', () => {
  it('keeps problem and prototype fields readable from stored specs', async () => {
    runtime = makeRuntime()
    next = script(
      JSON.stringify({
        ...JSON.parse(ANALYSIS),
        prototype: {
          kind: 'static',
          status: 'executed',
          locator: 'docs/product/design.md#2',
          version: 'v1',
          executed_samples: ['SMP-1'],
          observed: '按线框演练通过',
        },
      }),
    )
    const reqId = submit()
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    const analysis = requireValue(runtime.repo.latestAnalysis(reqId))
    expect(analysis.prototype).toEqual({
      kind: 'static',
      status: 'executed',
      locator: 'docs/product/design.md#2',
      version: 'v1',
      executedSamples: ['SMP-1'],
      observed: '按线框演练通过',
    })
  })

  it('reads historical camelCase spec blocks without losing samples', async () => {
    runtime = makeRuntime()
    next = script(ANALYSIS)
    const reqId = submit()
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)

    const legacy = {
      scope: [],
      problem: { phenomenon: '现象', fixCriteria: '修复判据' },
      prototype: {
        kind: 'static',
        status: 'pending',
        locator: 'docs/product/design.md#2',
        version: 'v1',
        executedSamples: ['SMP-1'],
        observed: '',
      },
    }
    runtime.repo.db
      .prepare('UPDATE requirement_analysis_specs SET spec_json = ? WHERE req_id = ?')
      .run(JSON.stringify(legacy), reqId)
    const analysis = requireValue(runtime.repo.latestAnalysis(reqId))
    expect(analysis.problem?.fixCriteria).toBe('修复判据')
    expect(analysis.prototype?.executedSamples).toEqual(['SMP-1'])
  })

  it('keeps problem inputs readable end to end', async () => {
    runtime = makeRuntime()
    const payload = problemPayload()
    delete payload['problem']
    next = script(JSON.stringify({ ...problemPayload() }))
    const submitted = runtime.submit({
      text: '看板刷新后筛选条件丢失',
      by: 'owner',
      source: 'test:source',
      analyze: false,
    })
    expect(submitted.ok, submitted.message).toBe(true)
    const reqId = stringFieldOf(submitted.data, 'reqId')
    const outcome = await runtime.analyzeRequirement(reqId)
    expect(outcome.ok, outcome.message).toBe(true)
    const analysis = requireValue(runtime.repo.latestAnalysis(reqId))
    expect(analysis.inputKind).toBe('problem')
    expect(analysis.problem).toMatchObject({
      phenomenon: '刷新后筛选条件丢失',
      fixCriteria: '刷新后仍按当前筛选条件展示',
    })
  })
})
