import { describe, expect, it, vi } from 'vitest'
import { withProgressTracking } from '../src/runtime/agent-progress.js'
import { ProgressTracker } from '../src/domain/progress.js'
import type { AgentRunResult, AgentSession, AgentTurnRequest } from '../src/runtime/agent-runner.js'
import { asyncResult } from './support/runtime.js'

function completed(turn: AgentTurnRequest): AgentRunResult {
  return {
    status: 'completed',
    text: 'ok',
    sessionId: 's1',
    reason: '',
    transcriptPath: turn.transcriptPath,
    durationMs: 1,
    toolCalls: [],
  }
}

function bareSession(send: (turn: AgentTurnRequest) => Promise<AgentRunResult>): AgentSession {
  return {
    sessionId: 's1',
    send,
    close() {
      return asyncResult(() => {})
    },
  }
}

describe('progress tracking wrapper selection', () => {
  it('returns the original session for undefined and empty requirement ids', () => {
    const base = bareSession((turn) => asyncResult(() => completed(turn)))
    expect(withProgressTracking(base, undefined, new ProgressTracker())).toBe(base)
    expect(withProgressTracking(base, '', new ProgressTracker())).toBe(base)
  })
})

describe('progress tracking wrapper forwarding', () => {
  it('forwards identity, readiness and close while recording activity', async () => {
    const tracker = new ProgressTracker()
    const ensureReady = vi.fn(() => asyncResult(() => undefined))
    const close = vi.fn(() => asyncResult(() => undefined))
    const seen: AgentTurnRequest[] = []
    const signal = new AbortController().signal
    const base: AgentSession = {
      sessionId: 's1',
      parentSessionId: 'parent-1',
      ensureReady,
      send(turn) {
        return asyncResult(() => {
          seen.push(turn)
          turn.onActivity?.([{ type: 'tool' }])
          return completed(turn)
        })
      },
      close,
    }

    const wrapped = withProgressTracking(base, 'req-1', tracker)
    expect(wrapped.sessionId).toBe('s1')
    expect(wrapped.parentSessionId).toBe('parent-1')
    expect(typeof wrapped.ensureReady).toBe('function')

    await wrapped.ensureReady?.()
    expect(ensureReady).toHaveBeenCalledTimes(1)

    const result = await wrapped.send({
      prompt: 'do work',
      timeoutMs: 10_000,
      idleTimeoutMs: 1_000,
      transcriptPath: '/tmp/turn.log',
      signal,
      key: 'turn-key',
    })
    expect(result.text).toBe('ok')
    expect(seen[0]).toMatchObject({
      prompt: 'do work',
      timeoutMs: 10_000,
      idleTimeoutMs: 1_000,
      transcriptPath: '/tmp/turn.log',
      signal,
      key: 'turn-key',
    })
    expect(seen[0]?.onActivity).toBeTypeOf('function')
    expect(tracker.last('req-1')).toBeGreaterThan(0)

    await wrapped.close()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps the caller activity handler after recording progress', async () => {
    const tracker = new ProgressTracker()
    const seen: AgentTurnRequest[] = []
    const onActivity = vi.fn()
    const wrapped = withProgressTracking(
      bareSession((turn) =>
        asyncResult(() => {
          seen.push(turn)
          return completed(turn)
        }),
      ),
      'req-2',
      tracker,
    )

    await wrapped.send({ prompt: 'p', transcriptPath: '/tmp/t.log', onActivity })
    expect(onActivity).not.toHaveBeenCalled()
    expect(tracker.last('req-2')).toBe(0)

    seen[0]?.onActivity?.([{ type: 'tool' }, { type: 'text' }])
    expect(onActivity).toHaveBeenCalledWith([{ type: 'tool' }, { type: 'text' }])
    expect(tracker.last('req-2')).toBeGreaterThan(0)
  })

  it('omits optional members the wrapped session does not expose', () => {
    const wrapped = withProgressTracking(
      bareSession((turn) => asyncResult(() => completed(turn))),
      'req-3',
      new ProgressTracker(),
    )

    expect(wrapped.parentSessionId).toBeUndefined()
    expect(typeof wrapped.ensureReady).toBe('undefined')
    expect(Object.hasOwn(wrapped, 'parentSessionId')).toBe(false)
    expect(Object.hasOwn(wrapped, 'ensureReady')).toBe(false)
  })
})
