import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MUTATION_TIMEOUT_MINUTES,
  MAX_MUTATION_TIMEOUT_MINUTES,
  resolveMutationTimeoutMinutes,
} from '../../../scripts/ts/mutation-timeout.js'

describe('mutation timeout resolution', () => {
  it('falls back to the repository default when the variable is absent or blank', () => {
    expect(resolveMutationTimeoutMinutes(undefined)).toEqual({
      ok: true,
      minutes: DEFAULT_MUTATION_TIMEOUT_MINUTES,
    })
    expect(resolveMutationTimeoutMinutes('')).toEqual({
      ok: true,
      minutes: DEFAULT_MUTATION_TIMEOUT_MINUTES,
    })
    expect(resolveMutationTimeoutMinutes('   ')).toEqual({
      ok: true,
      minutes: DEFAULT_MUTATION_TIMEOUT_MINUTES,
    })
  })

  it('accepts a positive integer minute budget within the cap', () => {
    expect(resolveMutationTimeoutMinutes('1')).toEqual({ ok: true, minutes: 1 })
    expect(resolveMutationTimeoutMinutes(' 2 ')).toEqual({ ok: true, minutes: 2 })
    expect(resolveMutationTimeoutMinutes('240')).toEqual({ ok: true, minutes: 240 })
    expect(resolveMutationTimeoutMinutes(String(MAX_MUTATION_TIMEOUT_MINUTES))).toEqual({
      ok: true,
      minutes: MAX_MUTATION_TIMEOUT_MINUTES,
    })
  })

  it('rejects values that are not plain positive integers', () => {
    for (const raw of ['abc', '1.5', '-1', '0', '+3', '1e3']) {
      const result = resolveMutationTimeoutMinutes(raw)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.error).toContain(raw)
    }
  })

  it('rejects a budget above the cap', () => {
    const result = resolveMutationTimeoutMinutes(String(MAX_MUTATION_TIMEOUT_MINUTES + 1))
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(String(MAX_MUTATION_TIMEOUT_MINUTES))
  })
})
