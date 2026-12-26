import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { AGENT_PRODUCT } from '../src/domain/agents.js'
import { AgentRunner, type AgentRunRequest } from '../src/runtime/agent-runner.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-host-stream-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function setup(existing: boolean) {
  const config = resolveConfig(
    {
      project: 'demo',
      projectPath: dir,
      recordsRoot: join(dir, '.records'),
      agent: { provider: 'configured', model: 'local', timeoutSeconds: 30 },
    },
    dir,
  )
  const request: AgentRunRequest = {
    role: AGENT_PRODUCT,
    cwd: dir,
    prompt: '继续分析',
    permission: 'workspace-write',
    transcriptPath: join(dir, 'analysis.jsonl'),
    ...(existing ? { childSessionId: 'existing-child' } : {}),
    source: 'dsh-session:session-caller:turn',
    workKey: 'analysis:req-1',
    timeoutMs: 2000,
  }
  type Listener = (session: unknown, event: unknown) => void
  let listener: Listener | undefined
  const startActivation = vi.fn()
  const sendMessage = vi.fn()
  const ctx = {
    agents: { get: (id: string) => ({ id, session: { id } }) },
    sessionQuery: {
      observeSession: (id: string) =>
        Promise.resolve({ header: { id: existing ? id : 'other-child' }, events: [] }),
    },
    subagents: { startActivation, sendMessage },
    on: (_eventName: string, callback: Listener) => {
      listener = callback
      return undefined
    },
  }
  function emit(event: unknown) {
    if (!listener) throw new Error('No subscription')
    listener({ id: 'existing-child' }, event)
  }
  return {
    runner: new AgentRunner({ ctx, agent: config.agent, config }),
    request,
    emit,
    sendMessage,
    startActivation,
  }
}

describe('native subagent host capability boundaries', () => {
  it('ignores a malformed stream item and accepts a complete follow-up with no disposer', async () => {
    const { runner, request, sendMessage, emit, startActivation } = setup(true)
    const seen: string[] = []
    sendMessage.mockImplementation(() => {
      emit(null)
      emit({
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: '已分析' }] } },
      })
      emit({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
      return Promise.resolve('message-1')
    })
    const result = await runner.run({
      ...request,
      dispatchKey: 'work-1',
      onActivity: (events) => {
        seen.push(...events.map((event) => String(event['type'])))
      },
    })
    expect(result).toMatchObject({
      status: 'completed',
      text: '已分析',
      sessionId: 'existing-child',
      parentSessionId: 'session-caller',
    })
    expect(seen).toEqual(['assistant/message', 'turn/end'])
    expect(startActivation).not.toHaveBeenCalled()
  })

  it('returns an aborted status without starting a replacement if the host does not expose interrupt', async () => {
    const { runner, request, sendMessage, startActivation } = setup(true)
    const controller = new AbortController()
    sendMessage.mockImplementation(() => {
      controller.abort()
      return Promise.resolve('message-1')
    })
    const result = await runner.run({ ...request, signal: controller.signal })
    expect(result).toMatchObject({ status: 'aborted', sessionId: 'existing-child' })
    expect(startActivation).not.toHaveBeenCalled()
  })

  it('refuses a missing named child and never falls through to a fresh activation', async () => {
    const { runner, request, sendMessage, startActivation } = setup(false)
    await expect(runner.run({ ...request, childSessionId: 'lost' })).rejects.toThrow(
      '子会话 lost 不存在或不可续发',
    )
    expect(sendMessage).not.toHaveBeenCalled()
    expect(startActivation).not.toHaveBeenCalled()
  })

  it('surfaces the original creation error if a concurrent child claim wins and clears pending timers', async () => {
    vi.useFakeTimers()
    const { runner, request, sendMessage, startActivation } = setup(false)
    startActivation.mockRejectedValue(new Error('DUPLICATE_CHILD'))
    const baseline = vi.getTimerCount()
    await expect(runner.run({ ...request, idleTimeoutMs: 750 })).rejects.toThrow(
      '启动原生子 Agent 失败：DUPLICATE_CHILD',
    )
    expect(startActivation).toHaveBeenCalledOnce()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(baseline)
  })
})
