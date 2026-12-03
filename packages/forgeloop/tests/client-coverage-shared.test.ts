import { describe, expect, it } from 'vitest'
import { formatMoment, heartbeatStale, scalarText, shortSha } from '../src/client/parts/shared'
import * as part04 from '../src/client/parts/part-04'

describe('client scalar text', () => {
  it('keeps strings unchanged and stringifies numbers and booleans', () => {
    expect(scalarText('forgeloop')).toBe('forgeloop')
    expect(scalarText('')).toBe('')
    expect(scalarText(0)).toBe('0')
    expect(scalarText(42)).toBe('42')
    expect(scalarText(-1.5)).toBe('-1.5')
    expect(scalarText(true)).toBe('true')
    expect(scalarText(false)).toBe('false')
  })

  it('renders the dash placeholder for nullish and structured values', () => {
    expect(scalarText(null)).toBe('—')
    expect(scalarText(undefined)).toBe('—')
    expect(scalarText({ value: 1 })).toBe('—')
    expect(scalarText(['value'])).toBe('—')
  })
})

describe('client digest shortening', () => {
  it('keeps values of at most sixteen characters unchanged', () => {
    expect(shortSha('a'.repeat(16))).toBe('a'.repeat(16))
    expect(shortSha('abc123')).toBe('abc123')
    expect(shortSha(123)).toBe('123')
  })

  it('ellipsizes longer values after sixteen characters', () => {
    expect(shortSha('a'.repeat(17))).toBe(`${'a'.repeat(16)}…`)
    expect(shortSha('0123456789abcdef-fedcba9876543210')).toBe('0123456789abcdef…')
  })

  it('renders the dash placeholder for falsy digests', () => {
    expect(shortSha('')).toBe('—')
    expect(shortSha(undefined)).toBe('—')
    expect(shortSha(null)).toBe('—')
    expect(shortSha(0)).toBe('—')
  })
})

describe('client moment formatting', () => {
  it('renders the dash placeholder for empty input', () => {
    expect(formatMoment(undefined)).toBe('—')
    expect(formatMoment(null)).toBe('—')
    expect(formatMoment('')).toBe('—')
    expect(formatMoment(0)).toBe('—')
  })

  it('keeps unparsable text instead of inventing a date', () => {
    expect(formatMoment('not-a-date')).toBe('not-a-date')
    expect(formatMoment('2026-13-45T99:99:99Z')).toBe('2026-13-45T99:99:99Z')
  })

  it('formats parseable timestamps into distinct locale strings', () => {
    const first = formatMoment('2020-01-01T00:00:00.000Z')
    const second = formatMoment('2021-06-15T12:30:00.000Z')
    expect(first).not.toBe('—')
    expect(first).not.toBe('2020-01-01T00:00:00.000Z')
    expect(first).not.toBe(second)
  })
})

describe('client heartbeat staleness', () => {
  it('treats missing and unparsable heartbeats as not stale', () => {
    expect(heartbeatStale(undefined)).toBe(false)
    expect(heartbeatStale('')).toBe(false)
    expect(heartbeatStale('not-a-date')).toBe(false)
  })

  it('flags heartbeats older than sixty seconds only', () => {
    const now = Date.now()
    expect(heartbeatStale(new Date(now - 120_000))).toBe(true)
    expect(heartbeatStale(new Date(now - 5_000))).toBe(false)
    expect(heartbeatStale(new Date(now + 300_000))).toBe(false)
    expect(heartbeatStale(new Date(now - 120_000).toISOString())).toBe(true)
  })

  it('is re-exported by part-04 with the same rule', () => {
    expect(part04.heartbeatStale(new Date(Date.now() - 120_000))).toBe(true)
    expect(part04.heartbeatStale(undefined)).toBe(false)
  })
})

describe('client failure state classification', () => {
  it('marks failed, blocked and awaiting_user as failure states', () => {
    expect(part04.isFailureState('failed')).toBe(true)
    expect(part04.isFailureState('blocked')).toBe(true)
    expect(part04.isFailureState('awaiting_user')).toBe(true)
  })

  it('does not treat other task states as failure states', () => {
    expect(part04.isFailureState('running')).toBe(false)
    expect(part04.isFailureState('delivered')).toBe(false)
    expect(part04.isFailureState('awaiting_input')).toBe(false)
    expect(part04.isFailureState('')).toBe(false)
  })
})

describe('client commit message fallback', () => {
  it('keeps non-blank messages exactly as written', () => {
    expect(part04.commitMessageText('fix(client): 拆分卡片')).toBe('fix(client): 拆分卡片')
    expect(part04.commitMessageText('  fix: keep spaces  ')).toBe('  fix: keep spaces  ')
  })

  it('shows the explicit fallback for blank or non-string values', () => {
    expect(part04.commitMessageText('')).toBe('无提交信息')
    expect(part04.commitMessageText('   \n\t ')).toBe('无提交信息')
    expect(part04.commitMessageText(null)).toBe('无提交信息')
    expect(part04.commitMessageText(undefined)).toBe('无提交信息')
    expect(part04.commitMessageText(42)).toBe('无提交信息')
    expect(part04.commitMessageText({ message: 'fix' })).toBe('无提交信息')
  })
})
