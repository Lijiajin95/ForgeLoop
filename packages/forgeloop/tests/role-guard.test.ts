import { describe, expect, it } from 'vitest'
import { apply } from '../src/index.js'
import type { RawConfig } from '../src/config.js'

type GuardConfig = RawConfig & {
  readonly roleGuard?: { readonly allow: readonly string[] }
  readonly productGuard?: boolean
}

function applyGuard(ctx: Record<string, unknown>, config: GuardConfig): void {
  apply(ctx, config)
}

function fake() {
  const registered: string[] = []
  const restricted: Array<{ deny: string[] }> = []
  const listeners: Array<(payload: unknown) => void> = []
  const appended: Array<{ type: string; data: unknown }> = []
  const ctx = {
    get: (name: string) =>
      name === 'tools'
        ? {
            schemas: () => [
              { name: 'forgeloop_read_project_doc' },
              { name: 'forgeloop_web_search' },
              { name: 'forgeloop_submit_requirement' },
            ],
            restrict: (filter: { deny: string[] }) => {
              restricted.push(filter)
              return () => undefined
            },
            register: (definition: { name: string }) => {
              registered.push(definition.name)
              return () => undefined
            },
          }
        : undefined,
    on: (event: string, listener: (payload: unknown) => void) => {
      if (event !== 'agent/created') return () => undefined
      listeners.push(listener)
      return () => undefined
    },
    effect: (callback: () => unknown) => callback(),
  }
  const session = {
    append: (type: string, data: unknown) => {
      appended.push({ type, data })
    },
  }
  return { ctx, restricted, listeners, appended, session, registered }
}

describe('role guard preset', () => {
  it('denies every host tool outside the role allowlist', () => {
    const fakeCtx = fake()
    applyGuard(fakeCtx.ctx, {
      roleGuard: {
        allow: ['forgeloop_read_project_doc', 'forgeloop_web_search'],
      },
    })
    expect(fakeCtx.restricted).toEqual([{ deny: ['forgeloop_submit_requirement'] }])
  })

  it('keeps the product guard alias on the product allowlist', () => {
    const fakeCtx = fake()
    applyGuard(fakeCtx.ctx, { productGuard: true })
    expect(fakeCtx.restricted[0]?.deny).toContain('forgeloop_submit_requirement')
    expect(fakeCtx.restricted[0]?.deny).not.toContain('forgeloop_read_project_doc')
  })

  it('reads tool names from getAll when the host exposes no schemas', () => {
    const restricted: Array<{ deny: string[] }> = []
    const ctx = {
      get: (name: string) =>
        name === 'tools'
          ? {
              getAll: () => [
                { name: 'forgeloop_read_project_doc' },
                { name: 'forgeloop_submit_requirement' },
              ],
              restrict: (filter: { deny: string[] }) => {
                restricted.push(filter)
                return () => undefined
              },
            }
          : undefined,
      on: () => () => undefined,
    }
    applyGuard(ctx, { productGuard: true })
    expect(restricted[0]?.deny).toEqual(['forgeloop_submit_requirement'])
  })
  it('does not fail the role guard when the host has not exposed tools yet', () => {
    const ctx = { get: () => undefined, on: () => () => undefined }
    expect(() => {
      applyGuard(ctx, { productGuard: true })
    }).not.toThrow()
  })
  it('caps the child sandbox at workspace-write when the host exposes agent creation', () => {
    const fakeCtx = fake()
    applyGuard(fakeCtx.ctx, { roleGuard: { allow: [] } })
    expect(fakeCtx.listeners).toHaveLength(1)
    fakeCtx.listeners[0]?.({ agent: { session: fakeCtx.session } })
    expect(fakeCtx.appended).toEqual([
      { type: 'sandbox/mode', data: { mode: 'workspace-write', source: 'delegation' } },
    ])
  })

  it('skips the sandbox cap when the host has no agent event seam', () => {
    const fakeCtx = fake()
    const ctx = { ...fakeCtx.ctx, on: undefined }
    expect(() => {
      applyGuard(ctx, { roleGuard: { allow: [] } })
    }).not.toThrow()
    expect(fakeCtx.restricted).toHaveLength(1)
  })

  it('fails loudly when the host cannot restrict tools', () => {
    expect(() => {
      applyGuard({ get: () => ({}) }, { roleGuard: { allow: [] } })
    }).toThrow('tools.restrict')
  })
})

it.each([{}, { schemas: () => null }, { getAll: () => ({ unavailable: true }) }])(
  'does not manufacture a deny list from an absent or invalid tool catalogue',
  (source) => {
    const restrictions: unknown[] = []
    const tools = { ...source, restrict: (value: unknown) => restrictions.push(value) }
    applyGuard({ tools }, { roleGuard: { allow: [] } })
    expect(restrictions).toEqual([])
  },
)
