import { describe, expect, it } from 'vitest'
import { installSessionSurface } from '../src/session/index.js'

function failingRegistry() {
  const register = async (): Promise<() => Promise<void>> => async () => {
    throw new Error('preset dispose failed')
  }
  return { register }
}

describe('session surface dispose', () => {
  it('absorbs rejected business preset disposers', async () => {
    const ctx = {
      get: (name: string) => (name === 'agentPresets' ? failingRegistry() : undefined),
      on: () => () => undefined,
    }
    const surface = installSessionSurface(ctx as never, { log: () => undefined })
    const ready = await surface.ready
    expect(ready.ok).toBe(true)

    await surface.dispose()
  })
})
