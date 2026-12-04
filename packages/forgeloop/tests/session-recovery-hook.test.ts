import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSessionSurface } from '../src/session/index.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'
import { resolveConfig } from '../src/config.js'
import { asyncResult, requireValue } from './support/runtime.js'

describe('session surface recovery publisher', () => {
  it('registers a publisher that appends the recovered result to the business session', async () => {
    const appended: Array<{ type: string; data: unknown }> = []
    const session = {
      append: (type: string, data: unknown) => {
        appended.push({ type, data })
        return {}
      },
    }
    const root = mkdtempSync(join(tmpdir(), 'forgeloop-session-recovery-'))
    const runtime = new ForgeLoopRuntime({
      ctx: {},
      config: resolveConfig(
        {
          project: 'demo',
          projectPath: root,
          recordsRoot: join(root, '.forgeloop'),
          owner: 'owner',
          agent: { provider: 'fake', model: 'fake', timeoutSeconds: 30 },
        },
        root,
      ),
    })
    try {
      const surface = installSessionSurface(
        {
          on: () => () => undefined,
          agentPresets: { register: () => asyncResult(() => () => asyncResult(() => undefined)) },
          agents: { get: () => ({ session }) },
        },
        { runtime, config: runtime.config },
      )
      const publisher = requireValue(runtime.recoveredAnalysisPublisher, '恢复结果回放器')
      await publisher(
        {
          reqId: 'req-1',
          project: 'demo',
          status: 'specified',
          blockedReason: '',
          versions: [],
          submittedBy: 'owner',
          source: 'dsh-session:session-biz:message-1',
        },
        { state: 'failed', detail: '模型不可用' },
      )
      expect(appended[0]).toMatchObject({
        type: 'plugin:forgeloop/error',
        data: { reqId: 'req-1', kind: 'analysis' },
      })
      await surface.dispose()
    } finally {
      runtime.close()
      rmSync(root, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
    }
  })
})

describe('preset registration with a late-ready host', () => {
  it('registers presets on the host context when agentPresets appears', async () => {
    let registrations = 0
    const registry = {
      register: () =>
        asyncResult(() => {
          registrations += 1
          return () => asyncResult(() => undefined)
        }),
      composedPreset: () => 'forgeloop',
    }
    const ctx = {
      get: (name: string) => (name === 'agentPresets' ? registry : undefined),
      inject: (_deps: readonly string[], _callback: (scope: unknown) => void) => ({}),
      on: () => () => undefined,
    }
    const surface = installSessionSurface(ctx, {
      tenants: { forCwd: () => asyncResult(() => undefined) },
    })
    const ready = await surface.ready
    expect(ready.ok).toBe(true)
    expect(registrations).toBeGreaterThanOrEqual(1)
    await surface.dispose()
  })
})
