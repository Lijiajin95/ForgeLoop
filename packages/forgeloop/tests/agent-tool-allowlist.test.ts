import { describe, expect, it } from 'vitest'
import { restrictToolNames } from '../src/runtime/agent-runner.js'

interface ToolSchemas {
  schemas(): Array<{ name?: string }>
}

function tools(names: string[]): ToolSchemas {
  return { schemas: () => names.map((name) => ({ name })) }
}

describe('tool allowlist enforcement', () => {
  it('denies every tool outside the allowlist', () => {
    const calls: unknown[] = []
    const ctx = {
      tools: { restrict: (filter: unknown) => calls.push(filter) },
    }
    restrictToolNames(ctx, tools(['a', 'b', 'c']), ['a'])
    expect(calls).toEqual([{ deny: ['b', 'c'] }])
  })

  it('refuses to run when the host cannot restrict tools', () => {
    expect(() => {
      restrictToolNames({}, tools(['a']), ['a'])
    }).toThrow('宿主未提供工具限制服务')
  })

  it('denies everything when no allowlist is given', () => {
    const calls: unknown[] = []
    const ctx = { tools: { restrict: (filter: unknown) => calls.push(filter) } }
    restrictToolNames(ctx, tools(['a', 'b']))
    expect(calls).toEqual([{ deny: ['a', 'b'] }])
  })
})
