import { describe, expect, it } from 'vitest'
import {
  assertSubagentModelSetting,
  modelRouteKey,
  parseSubagentModelSetting,
  resolveSubagentSelection,
  sameModelRoute,
  type SubagentModelSetting,
} from '../src/domain/subagent-models.js'

function settingOf(value: Record<string, unknown>): SubagentModelSetting {
  return parseSubagentModelSetting(value)
}

describe('subagent model routes', () => {
  it('keys a route by provider and model without ambiguity', () => {
    expect(modelRouteKey({ provider: 'a', model: 'b/c' })).toBe('a\u0000b/c')
  })

  it('compares only provider and model', () => {
    expect(sameModelRoute({ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' })).toBe(true)
    expect(sameModelRoute({ provider: 'p', model: 'm' }, { provider: 'q', model: 'm' })).toBe(false)
    expect(sameModelRoute({ provider: 'p', model: 'm' }, { provider: 'p', model: 'n' })).toBe(false)
  })
})

describe('subagent model setting parsing', () => {
  it('defaults to disabled with no routes and no default route', () => {
    expect(settingOf({})).toEqual({ enabled: false, allowedModels: [], defaultModel: null })
  })

  it('keeps an enabled allowlist and its default route', () => {
    expect(
      settingOf({
        enabled: true,
        allowedModels: [
          { provider: 'p1', model: 'm1' },
          { provider: 'p2', model: 'm2' },
        ],
        defaultModel: { provider: 'p2', model: 'm2' },
      }),
    ).toEqual({
      enabled: true,
      allowedModels: [
        { provider: 'p1', model: 'm1' },
        { provider: 'p2', model: 'm2' },
      ],
      defaultModel: { provider: 'p2', model: 'm2' },
    })
  })

  it('rejects a non-boolean enabled flag', () => {
    expect(() => settingOf({ enabled: 'yes' })).toThrow(/enabled/)
  })

  it('rejects a route whose provider or model is empty', () => {
    expect(() => settingOf({ allowedModels: [{ provider: '', model: 'm' }] })).toThrow(
      /provider|model/,
    )
    expect(() => settingOf({ defaultModel: { provider: 'p', model: '' } })).toThrow(
      /provider|model/,
    )
  })

  it('rejects a route that is not an object', () => {
    expect(() => settingOf({ allowedModels: ['p/m'] })).toThrow(/对象/)
    expect(() => settingOf({ defaultModel: 'p/m' })).toThrow(/对象/)
  })

  it('rejects a setting value that is not an object', () => {
    expect(() => parseSubagentModelSetting('enabled')).toThrow(/必须是对象/)
    expect(() => parseSubagentModelSetting(['a'])).toThrow(/必须是对象/)
  })

  it('rejects repeated routes in the allowlist', () => {
    expect(() =>
      settingOf({
        allowedModels: [
          { provider: 'p', model: 'm' },
          { provider: 'p', model: 'm' },
        ],
      }),
    ).toThrow(/重复/)
  })

  it('rejects an enabled allowlist that authorizes nothing', () => {
    const setting = settingOf({ enabled: true })
    expect(() => assertSubagentModelSetting(setting)).toThrow(/至少/)
  })

  it('accepts a disabled setting with no routes', () => {
    expect(() => assertSubagentModelSetting(settingOf({}))).not.toThrow()
  })

  it('accepts an enabled setting whose default route is authorized by the allowlist', () => {
    expect(() =>
      assertSubagentModelSetting(
        settingOf({
          enabled: true,
          allowedModels: [{ provider: 'p', model: 'm' }],
          defaultModel: { provider: 'p', model: 'm' },
        }),
      ),
    ).not.toThrow()
  })

  it('rejects a default route outside the enabled allowlist', () => {
    expect(() =>
      assertSubagentModelSetting(
        settingOf({
          enabled: true,
          allowedModels: [{ provider: 'p', model: 'm' }],
          defaultModel: { provider: 'q', model: 'm' },
        }),
      ),
    ).toThrow(/允许/)
  })
})

describe('subagent selection resolution', () => {
  const enabled = settingOf({
    enabled: true,
    allowedModels: [{ provider: 'p', model: 'm' }],
    defaultModel: { provider: 'p', model: 'm' },
  })

  it('inherits the parent selection when the parent supplies one', () => {
    const parent = { provider: 'parent-p', model: 'parent-m' }
    expect(resolveSubagentSelection({ setting: settingOf({}), parent })).toEqual({
      source: 'parent',
      provider: 'parent-p',
      model: 'parent-m',
    })
  })

  it('prefers the parent route over the configured default route', () => {
    expect(
      resolveSubagentSelection({
        setting: enabled,
        parent: { provider: 'parent-p', model: 'parent-m' },
      }),
    ).toEqual({
      source: 'parent',
      provider: 'parent-p',
      model: 'parent-m',
    })
  })

  it('uses the configured default route when no parent selection exists', () => {
    expect(resolveSubagentSelection({ setting: enabled, parent: null })).toEqual({
      source: 'default',
      provider: 'p',
      model: 'm',
    })
  })

  it('reports an explicit failure when neither a parent nor a default route exists', () => {
    expect(resolveSubagentSelection({ setting: settingOf({}), parent: null })).toEqual({
      source: 'none',
    })
  })

  it('rejects an explicit route the enabled allowlist does not authorize', () => {
    expect(() =>
      resolveSubagentSelection({
        setting: enabled,
        parent: null,
        requested: { provider: 'x', model: 'y' },
      }),
    ).toThrow(/允许/)
  })

  it('accepts an explicit route the enabled allowlist authorizes', () => {
    expect(
      resolveSubagentSelection({
        setting: enabled,
        parent: null,
        requested: { provider: 'p', model: 'm' },
      }),
    ).toEqual({ source: 'requested', provider: 'p', model: 'm' })
  })

  it('limits explicit selection to the parent route while the setting is disabled', () => {
    expect(() =>
      resolveSubagentSelection({
        setting: settingOf({}),
        parent: { provider: 'p', model: 'm' },
        requested: { provider: 'x', model: 'y' },
      }),
    ).toThrow(/允许/)
    expect(
      resolveSubagentSelection({
        setting: settingOf({}),
        parent: { provider: 'p', model: 'm' },
        requested: { provider: 'p', model: 'm' },
      }),
    ).toEqual({ source: 'requested', provider: 'p', model: 'm' })
  })

  it('rejects an explicit route when no parent selection exists and selection is disabled', () => {
    expect(() =>
      resolveSubagentSelection({
        setting: settingOf({}),
        parent: null,
        requested: { provider: 'p', model: 'm' },
      }),
    ).toThrow(/允许/)
  })
})
