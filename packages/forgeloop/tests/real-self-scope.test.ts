import { describe, expect, it } from 'vitest'
import { addCheckScriptActiveRoot } from '../../../scripts/ts/real-self-scope.ts'

describe('real self requirement check-script scope', () => {
  it('adds the declared m1-check script to the project active roots', () => {
    const updated = addCheckScriptActiveRoot(
      JSON.stringify({ activeRoots: ['packages/', 'scripts/ts/'], other: 1 }),
    )
    expect(updated).toContain('"activeRoots"')
    expect(updated).toContain('"packages/"')
    expect(updated).toContain('"scripts/m1-check.mjs"')
    expect(updated).toContain('"other": 1')
    expect(updated).not.toContain('"scripts/ts/"')
  })

  it('removes the protected gate implementation root so candidates cannot raise their own bar', () => {
    const profiles = addCheckScriptActiveRoot(
      JSON.stringify({ activeRoots: ['packages/', 'scripts/ts/', 'scripts/ts'] }),
    )
    expect(JSON.parse(profiles)).toEqual({
      activeRoots: ['packages/', 'scripts/m1-check.mjs'],
    })
  })

  it('is idempotent and leaves malformed profiles unchanged', () => {
    const once = addCheckScriptActiveRoot('{"activeRoots":["packages/"]}')
    expect(addCheckScriptActiveRoot(once)).toBe(once)
    expect(addCheckScriptActiveRoot('not json')).toBe('not json')
    expect(addCheckScriptActiveRoot('[]')).toBe('[]')
  })
})
