import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { ParentSessions, resolveParentAgent } from '../src/runtime/parent-session.js'

const id = 'session-a'

function resolve(ctx: Record<string, unknown>) {
  return resolveParentAgent(ctx, id, new AbortController().signal, 3000)
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('restoring an existing parent after host capabilities change', () => {
  it('releases the timeout after a successful resume and leaves ownership with the caller', async () => {
    const agent = { id }
    const dispose = vi.fn().mockResolvedValue(undefined)
    const ctx = { agents: { get: () => null, resume: () => Promise.resolve({ agent, dispose }) } }
    const baseline = vi.getTimerCount()
    const result = await resolve(ctx)
    expect(result.agent).toBe(agent)
    expect(result.sessionId).toBe(id)
    expect(vi.getTimerCount()).toBe(baseline)
    expect(dispose).not.toHaveBeenCalled()
    await result.owned?.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('refuses a revoked resume capability without leaving a deadline outstanding', async () => {
    const agents: Record<string, unknown> = { get: () => null, resume: vi.fn() }
    const ctx = {
      agents,
      get agentPresets() {
        delete agents['resume']
        return undefined
      },
    }
    const baseline = vi.getTimerCount()
    await expect(resolve(ctx)).rejects.toMatchObject({
      code: 'parent_unavailable',
      message: '宿主没有 agents.resume，无法恢复父会话',
    })
    expect(vi.getTimerCount()).toBe(baseline)
  })

  it('rejects a revoked controller instead of falling back to a different parent', async () => {
    const resume = vi.fn()
    const create = vi.fn()
    const controller = {
      get resolveAgent(): unknown {
        return undefined
      },
    }
    const method = vi.spyOn(controller, 'resolveAgent', 'get')
    const available = vi.fn()
    const ctx = { agents: { get: () => null, resume, create }, sessionController: controller }
    method.mockReturnValueOnce(available)
    try {
      await expect(resolve(ctx)).rejects.toMatchObject({
        code: 'parent_unavailable',
        message: '宿主没有 sessionController.resolveAgent',
      })
      expect(available).not.toHaveBeenCalled()
      expect(resume).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
    } finally {
      method.mockRestore()
    }
  })

  it('clears the resume deadline after a synchronous host failure without rewriting it', async () => {
    const error = new Error('host lost the lease')
    const baseline = vi.getTimerCount()
    await expect(
      resolve({
        agents: {
          get: () => null,
          resume: () => {
            throw error
          },
        },
      }),
    ).rejects.toBe(error)
    expect(vi.getTimerCount()).toBe(baseline)
  })

  it('releases a failed shared lookup so a later request for the same work can retry', async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce({ agent: { id } })
    const ctx = { agents: { get: () => null, create } }
    const resolver = new ParentSessions({
      ctx,
      project: 'demo',
      agent: {},
      resolveSelection: () => ({ provider: 'p', model: 'm' }),
    })
    const request = { workKey: 'shared', cwd: '/work' }
    const failed = await Promise.allSettled([resolver.resolve(request), resolver.resolve(request)])
    expect(failed.map((item) => item.status)).toEqual(['rejected', 'rejected'])
    expect(create).toHaveBeenCalledOnce()
    const retried = await resolver.resolve(request)
    expect(retried.agent).toEqual({ id })
    expect(create).toHaveBeenCalledTimes(2)
  })
})
