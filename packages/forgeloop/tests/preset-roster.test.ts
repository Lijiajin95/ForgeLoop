import { describe, expect, it, vi } from 'vitest'
import {
  registerForgeLoopProductPreset,
  registerForgeLoopSubagentPresets,
} from '../src/session/preset.js'
import {
  AGENT_DEV,
  AGENT_OPS,
  AGENT_ORCHESTRATOR,
  AGENT_PRODUCT,
  AGENT_VERIFY,
  DSH_STANDARD_PRESET,
  FORGELOOP_OPS_PRESET,
  FORGELOOP_PRODUCT_PRESET,
  FORGELOOP_REVIEW_PRESET,
  FORGELOOP_ROUTER_PRESET,
  FORGELOOP_VERIFY_PRESET,
  presetForRole,
} from '../src/domain/agents.js'
import { PRODUCT_TOOL_ALLOWLIST } from '../src/domain/analysis.js'
import {
  VERIFICATION_CHECK_TOOL,
  VERIFICATION_CONTROL_TOOL,
  VERIFICATION_EVIDENCE_TOOL,
  VERIFICATION_MATERIAL_TOOL,
} from '../src/runtime/verification-checks.js'
import { OPS_ARTIFACT_TOOL_NAMES } from '../src/runtime/ops-artifacts.js'
import { asyncResult } from './support/runtime.js'

interface GuardPlugin {
  readonly id: string
  readonly name: string
  readonly config: { readonly roleGuard: { readonly allow: readonly string[] } }
}

interface CapturedDefinition {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly plugins: readonly GuardPlugin[]
}

function fakeRegistry(options: { failAt?: number; failDisposeFor?: string } = {}) {
  const definitions: CapturedDefinition[] = []
  const disposed: string[] = []
  const register = vi.fn((definition: CapturedDefinition) =>
    asyncResult(() => {
      if (options.failAt === definitions.length) throw new Error('preset registry rejected')
      definitions.push(definition)
      return () =>
        asyncResult(() => {
          disposed.push(definition.id)
          if (definition.id === options.failDisposeFor) throw new Error('dispose rejected')
        })
    }),
  )
  return { definitions, disposed, register }
}

function allowOf(definition: CapturedDefinition | undefined): readonly string[] {
  return definition?.plugins[0]?.config.roleGuard.allow ?? []
}

describe('subagent preset roster', () => {
  it('registers the five role presets with their tool allowlists', async () => {
    const fake = fakeRegistry()
    const result = await registerForgeLoopSubagentPresets({
      get: (name: string) => (name === 'agentPresets' ? { register: fake.register } : undefined),
    })

    expect(result.ok).toBe(true)
    expect(result.reason).toBe('')
    expect(fake.definitions.map((definition) => definition.id)).toEqual([
      FORGELOOP_PRODUCT_PRESET,
      FORGELOOP_REVIEW_PRESET,
      FORGELOOP_ROUTER_PRESET,
      FORGELOOP_VERIFY_PRESET,
      FORGELOOP_OPS_PRESET,
    ])
    expect(fake.definitions.map(allowOf)).toEqual([
      [...PRODUCT_TOOL_ALLOWLIST],
      [],
      [],
      [
        VERIFICATION_CHECK_TOOL,
        VERIFICATION_MATERIAL_TOOL,
        VERIFICATION_CONTROL_TOOL,
        VERIFICATION_EVIDENCE_TOOL,
      ],
      [...OPS_ARTIFACT_TOOL_NAMES],
    ])
    expect(fake.definitions[0]?.plugins).toEqual([
      {
        id: 'forgeloop-forgeloop-product-guard',
        name: 'forgeloop-dsh',
        config: { roleGuard: { allow: [...PRODUCT_TOOL_ALLOWLIST] } },
      },
    ])
  })

  it('keeps the legacy product entry point registering only the product preset', async () => {
    const fake = fakeRegistry()
    const result = await registerForgeLoopProductPreset({
      agentPresets: { register: fake.register },
    })

    expect(result.ok).toBe(true)
    expect(fake.definitions).toHaveLength(1)
    expect(fake.definitions[0]?.id).toBe(FORGELOOP_PRODUCT_PRESET)
  })

  it('disposes every registration in reverse order', async () => {
    const fake = fakeRegistry()
    const result = await registerForgeLoopSubagentPresets({
      agentPresets: { register: fake.register },
    })

    expect(result.dispose).toBeTypeOf('function')
    await result.dispose?.()
    expect(fake.disposed).toEqual([
      FORGELOOP_OPS_PRESET,
      FORGELOOP_VERIFY_PRESET,
      FORGELOOP_ROUTER_PRESET,
      FORGELOOP_REVIEW_PRESET,
      FORGELOOP_PRODUCT_PRESET,
    ])
  })

  it('allows dispose to be called twice without rejecting', async () => {
    const fake = fakeRegistry()
    const result = await registerForgeLoopSubagentPresets({
      agentPresets: { register: fake.register },
    })

    await result.dispose?.()
    await expect(result.dispose?.()).resolves.toBeUndefined()
    expect(fake.disposed).toHaveLength(10)
  })

  it('reports a host without a usable preset registry', async () => {
    for (const ctx of [
      {},
      { agentPresets: {} },
      { agentPresets: { register: 'not-a-function' } },
    ]) {
      const result = await registerForgeLoopSubagentPresets(ctx)
      expect(result.ok).toBe(false)
      expect(result.reason).toContain('宿主没有 agentPresets 服务')
      expect(result.dispose).toBeUndefined()
    }
  })

  it('disposes presets already registered when a later registration fails', async () => {
    const fake = fakeRegistry({ failAt: 2 })
    const logged: string[] = []
    const result = await registerForgeLoopSubagentPresets(
      { agentPresets: { register: fake.register } },
      (message) => logged.push(message),
    )

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('preset registry rejected')
    expect(result.dispose).toBeUndefined()
    expect(fake.definitions.map((definition) => definition.id)).toEqual([
      FORGELOOP_PRODUCT_PRESET,
      FORGELOOP_REVIEW_PRESET,
    ])
    expect(fake.disposed).toEqual([FORGELOOP_REVIEW_PRESET, FORGELOOP_PRODUCT_PRESET])
    expect(logged).toEqual(['注册 ForgeLoop 子 Agent preset 失败：preset registry rejected'])
  })

  it('keeps rolling back when a partial disposer rejects', async () => {
    const fake = fakeRegistry({ failAt: 3, failDisposeFor: FORGELOOP_PRODUCT_PRESET })
    const result = await registerForgeLoopSubagentPresets({
      agentPresets: { register: fake.register },
    })

    expect(result.ok).toBe(false)
    expect(fake.definitions).toHaveLength(3)
    expect(fake.disposed).toEqual([
      FORGELOOP_ROUTER_PRESET,
      FORGELOOP_REVIEW_PRESET,
      FORGELOOP_PRODUCT_PRESET,
    ])
  })

  it('reports a first-registration failure through the default logger', async () => {
    const result = await registerForgeLoopProductPreset({
      agentPresets: {
        register: () =>
          asyncResult(() => {
            throw new Error('legacy preset rejected')
          }),
      },
    })

    expect(result).toMatchObject({ ok: false, reason: 'legacy preset rejected' })
  })

  it('reports a first-registration failure without disposers', async () => {
    const fake = fakeRegistry({ failAt: 0 })
    const result = await registerForgeLoopSubagentPresets({
      agentPresets: { register: fake.register },
    })

    expect(result.ok).toBe(false)
    expect(fake.definitions).toEqual([])
    expect(fake.disposed).toEqual([])
  })
})

describe('preset selection by role', () => {
  it('maps the dev role to the standard preset regardless of tools', () => {
    expect(presetForRole(AGENT_DEV)).toBe(DSH_STANDARD_PRESET)
    expect(presetForRole(AGENT_DEV, { tools: 'none' })).toBe(DSH_STANDARD_PRESET)
  })

  it('maps the orchestrator, verify and ops roles to their dedicated presets', () => {
    expect(presetForRole(AGENT_ORCHESTRATOR)).toBe(FORGELOOP_ROUTER_PRESET)
    expect(presetForRole(AGENT_VERIFY)).toBe(FORGELOOP_VERIFY_PRESET)
    expect(presetForRole(AGENT_OPS)).toBe(FORGELOOP_OPS_PRESET)
  })

  it('maps product work to the product preset and read-only work to review', () => {
    expect(presetForRole(AGENT_PRODUCT)).toBe(FORGELOOP_PRODUCT_PRESET)
    expect(presetForRole(AGENT_PRODUCT, { tools: 'default' })).toBe(FORGELOOP_PRODUCT_PRESET)
    expect(presetForRole(AGENT_PRODUCT, { tools: 'none' })).toBe(FORGELOOP_REVIEW_PRESET)
  })

  it('honours an explicit preset id for every role', () => {
    expect(presetForRole(AGENT_DEV, { presetId: 'custom' })).toBe('custom')
    expect(presetForRole(AGENT_PRODUCT, { tools: 'none', presetId: 'custom' })).toBe('custom')
    expect(presetForRole(AGENT_DEV, { presetId: '' })).toBe(DSH_STANDARD_PRESET)
  })
})
