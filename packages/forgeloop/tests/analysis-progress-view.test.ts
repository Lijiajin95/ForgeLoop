import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { resolveConfig } from '../src/config.js'
import type { AgentRunResult } from '../src/runtime/agent-runner.js'
import { ForgeLoopRuntime, type AgentLike } from '../src/runtime/service.js'
import { structuredSpecOf, withPromptRequirementSource } from './spec-fixture.js'
import { asyncResult, stringFieldOf } from './support/runtime.js'

const text = '门店订单列表支持按状态筛选'

function openRuntime(root: string, runner: AgentLike, now: () => Date): ForgeLoopRuntime {
  return new ForgeLoopRuntime({
    ctx: {},
    now,
    config: resolveConfig(
      {
        project: 'demo',
        projectPath: root,
        recordsRoot: join(root, 'records'),
        owner: 'owner',
        autoAdvance: false,
        agent: { provider: 'fake', model: 'fake-model' },
      },
      root,
    ),
    runner,
  })
}

function anyString(): unknown {
  return expect.any(String)
}

describe('current requirement analysis progress', () => {
  it('follows six attempts through corrections, automatic retries and a saved specification in both views', async () => {
    const calls: Array<(output: string | null) => void> = []
    let now = Date.parse('2026-11-30T06:50:54Z')
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-analysis-progress-'))
    const runner: AgentLike = {
      run(request) {
        return new Promise<AgentRunResult>((resolve) => {
          calls.push((output) => {
            resolve({
              status: output === null ? 'error' : 'completed',
              text: withPromptRequirementSource(request.prompt, output ?? ''),
              sessionId: 'analysis-test',
              reason: output === null ? '模型超时' : '',
              transcriptPath: request.transcriptPath,
              durationMs: 1,
              toolCalls: [],
            })
          })
        })
      },
    }
    const currentTime = () => new Date(now)
    const runtime = openRuntime(root, runner, currentTime)
    const activeRuns: Promise<unknown>[] = []
    try {
      const submitted = runtime.submit({
        text,
        by: 'owner',
        source: 'dsh-session:progress:message',
        analyze: false,
      })
      expect(submitted.ok, submitted.message).toBe(true)
      const reqId = stringFieldOf(submitted.data, 'reqId')
      const expectProgress = (progress: Record<string, unknown>) => {
        expect(runtime.sessionSummary('progress').requirements[0]).toMatchObject({
          reqId,
          analysisProgress: progress,
        })
        expect(runtime.requirementDetail(reqId).data).toMatchObject({ analysisProgress: progress })
      }
      const claim = () => {
        const request = runtime.repo.claimNextRequest('coordinator', currentTime().toISOString())
        if (!request || request.action !== 'analyze' || request.reqId !== reqId) {
          throw new Error('分析请求未被领取')
        }
        const result = runtime
          .executeRequest(request, new AbortController().signal)
          .then((outcome) => {
            runtime.repo.resolveRequestIfClaimed(
              request.requestId,
              outcome.state,
              outcome.detail,
              currentTime().toISOString(),
            )
            return outcome
          })
        activeRuns.push(result)
        return result
      }
      const firstAttempt = async () => {
        expectProgress({ phase: 'waiting', activeAttempt: null, attempts: [] })
        expect(
          runtime.requestOperation({ reqId, action: 'analyze', by: 'owner', source: 'test' }).ok,
        ).toBe(true)
        expectProgress({ phase: 'queued', activeAttempt: null })
        const pending = claim()
        await vi.waitFor(() => {
          expect(calls).toHaveLength(1)
        })
        expectProgress({ phase: 'analyzing', activeAttempt: 1, attempts: [] })
        calls[0]?.('{}')
        await vi.waitFor(() => {
          expect(calls).toHaveLength(2)
        })
        expectProgress({
          phase: 'retrying',
          activeAttempt: 2,
          attempts: [
            expect.objectContaining({ attempt: 1, outcome: 'failed', detail: anyString() }),
          ],
        })
        calls[1]?.(null)
        expect((await pending).state).toBe('failed')
        expectProgress({
          phase: 'awaiting_retry',
          activeAttempt: null,
          retryNotBefore: '2026-11-30T06:51:24.000Z',
        })
        expect(runtime.analysisQueue.autoRetry()).toEqual([])
        now += 30_000
        expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])
        expectProgress({ phase: 'retry_queued', activeAttempt: null })
      }
      const secondAttempt = async () => {
        const pending = claim()
        await vi.waitFor(() => {
          expect(calls).toHaveLength(3)
        })
        expectProgress({ phase: 'retrying', activeAttempt: 3 })
        calls[2]?.('{}')
        await vi.waitFor(() => {
          expect(calls).toHaveLength(4)
        })
        expectProgress({ phase: 'retrying', activeAttempt: 4 })
        calls[3]?.(null)
        expect((await pending).state).toBe('failed')
        expectProgress({ phase: 'awaiting_retry', retryNotBefore: '2026-11-30T06:53:24.000Z' })
        now += 120_000
        expect(runtime.analysisQueue.autoRetry()).toEqual([reqId])
      }
      const finalAttempt = async () => {
        const pending = claim()
        await vi.waitFor(() => {
          expect(calls).toHaveLength(5)
        })
        expectProgress({ phase: 'retrying', activeAttempt: 5 })
        calls[4]?.('{}')
        await vi.waitFor(() => {
          expect(calls).toHaveLength(6)
        })
        expectProgress({ phase: 'retrying', activeAttempt: 6 })
        calls[5]?.(
          structuredSpecOf({
            goal: text,
            scenarios: ['店长按状态筛选'],
            acceptance_criteria: ['只显示匹配状态的订单'],
            clarifications: [],
          }),
        )
        expect((await pending).state).toBe('done')
        expectProgress({
          phase: 'ready',
          activeAttempt: null,
          attemptCount: 6,
          attempts: [
            expect.objectContaining({ attempt: 1, outcome: 'failed' }),
            expect.objectContaining({ attempt: 2, outcome: 'failed' }),
            expect.objectContaining({ attempt: 3, outcome: 'failed' }),
            expect.objectContaining({ attempt: 4, outcome: 'failed' }),
            expect.objectContaining({ attempt: 5, outcome: 'failed' }),
            expect.objectContaining({ attempt: 6, outcome: 'done' }),
          ],
        })
      }
      const revise = () => {
        expect(
          runtime.revise({ reqId, text: text + '和日期', by: 'owner', source: 'test' }).ok,
        ).toBe(true)
        expectProgress({
          phase: 'waiting',
          activeAttempt: null,
          attempts: [],
          requirementVersion: 2,
        })
        expect(runtime.sessionSummary('progress').requirements[0]).toMatchObject({ goal: '' })
      }
      await firstAttempt()
      await secondAttempt()
      await finalAttempt()
      revise()
    } finally {
      const settle = setInterval(() => {
        calls.forEach((reply) => {
          reply(null)
        })
      }, 1)
      try {
        await Promise.allSettled(activeRuns)
      } finally {
        clearInterval(settle)
        runtime.close()
        rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
      }
    }
  })

  it('shows a structural failure as stopped retrying, and shows stop and cancellation separately', async () => {
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-analysis-progress-'))
    const runtime = openRuntime(
      root,
      {
        run(request) {
          return asyncResult(() => {
            return {
              status: 'completed',
              text: '{}',
              sessionId: 'analysis-test',
              reason: '',
              transcriptPath: request.transcriptPath,
              durationMs: 1,
              toolCalls: [],
            }
          })
        },
      },
      () => new Date('2026-11-30T06:50:54Z'),
    )
    try {
      const submitted = runtime.submit({ text, by: 'owner', source: 'test', analyze: false })
      expect(submitted.ok).toBe(true)
      const reqId = stringFieldOf(submitted.data, 'reqId')
      expect((await runtime.analyzeRequirement(reqId)).ok).toBe(false)
      expect(runtime.requirementDetail(reqId).data).toMatchObject({
        analysisProgress: {
          phase: 'failed',
          retryNotBefore: null,
          activeAttempt: null,
          attemptCount: 2,
          attempts: [
            expect.objectContaining({ outcome: 'failed', failureKind: 'structural' }),
            expect.objectContaining({ outcome: 'failed', failureKind: 'structural' }),
          ],
        },
      })
      expect(runtime.stop({ reqId, by: 'owner', reason: '暂停处理' }).ok).toBe(true)
      expect(runtime.requirementDetail(reqId).data).toMatchObject({
        analysisProgress: { phase: 'stopped', reason: '暂停处理' },
      })
      expect(runtime.cancel({ reqId, by: 'owner', reason: '取消' }).ok).toBe(true)
      expect(runtime.requirementDetail(reqId).data).toMatchObject({
        analysisProgress: { phase: 'cancelled' },
      })
    } finally {
      runtime.close()
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})
