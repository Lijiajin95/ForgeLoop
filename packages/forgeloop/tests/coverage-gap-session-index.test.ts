import { describe, expect, it } from 'vitest'
import { installSessionSurface } from '../src/session/index.js'
import { asyncResult } from './support/runtime.js'

function failingRegistry() {
  const register = (): Promise<() => Promise<void>> =>
    asyncResult(
      () => () =>
        asyncResult(() => {
          throw new Error('preset dispose failed')
        }),
    )
  return { register }
}

describe('session surface dispose', () => {
  it('absorbs rejected business preset disposers', async () => {
    const ctx = {
      get: (name: string) => (name === 'agentPresets' ? failingRegistry() : undefined),
      on: () => () => undefined,
    }
    const surface = installSessionSurface(ctx, { log: () => undefined })
    const ready = await surface.ready
    expect(ready.ok).toBe(true)

    await surface.dispose()
  })
})
