import { describe, expect, it } from 'vitest'
import { installSessionSurface } from '../src/session/index.js'

describe('session surface recovery publisher', () => {
  it('registers a publisher that appends the recovered result to the business session', async () => {
    const appended: Array<{ type: string; data: unknown }> = []
    const session = {
      append: (type: string, data: unknown) => {
        appended.push({ type, data })
        return {}
      },
    }
    const runtime = {
      repo: { latestAnalysis: () => null },
      now: () => '2026-12-01T00:00:00.000Z',
    } as never
    const surface = installSessionSurface(
      {
        on: () => () => undefined,
        agentPresets: { register: async () => async () => undefined },
        agents: { get: () => ({ session }) },
      },
      { runtime, config: {} as never },
    )
    const publisher = (
      runtime as { recoveredAnalysisPublisher?: (req: unknown, out: unknown) => Promise<void> }
    ).recoveredAnalysisPublisher
    expect(typeof publisher).toBe('function')
    await publisher?.(
      {
        reqId: 'req-1',
        source: 'dsh-session:session-biz:message-1',
      },
      { state: 'failed', detail: '模型不可用' },
    )
    expect(appended[0]).toMatchObject({
      type: 'plugin:forgeloop/error',
      data: { reqId: 'req-1', kind: 'analysis' },
    })
    await surface.dispose()
  })
})

describe('preset registration through host injection', () => {
  it('registers presets in the injected context when the host exposes inject', async () => {
    let registrations = 0
    const registry = {
      register: async () => {
        registrations += 1
        return async () => undefined
      },
      composedPreset: () => 'forgeloop',
    }
    const child = { get: (name: string) => (name === 'agentPresets' ? registry : undefined) }
    const ctx = {
      inject: (_deps: readonly string[], callback: (scope: unknown) => void) => {
        callback(child)
        return {}
      },
      on: () => () => undefined,
    }
    const surface = installSessionSurface(ctx, { tenants: { forCwd: async () => undefined } })
    const ready = await surface.ready
    expect(ready.ok).toBe(true)
    expect(registrations).toBeGreaterThanOrEqual(1)
    await surface.dispose()
  })
})
