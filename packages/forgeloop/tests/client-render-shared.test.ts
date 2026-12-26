import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  Chip,
  changeList,
  formatMoment,
  heartbeatStale,
  scalarText,
  shortSha,
  shortCommitId,
} from '../src/client/parts/shared'

interface ElementNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

interface LoaderOptions {
  id: string
  factory(require: (name: string) => unknown): unknown
}

const fakeReact = {
  createElement: (
    type: ElementNode['type'],
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): ElementNode => ({ type, props: props ?? {}, children }),
}

beforeAll(async () => {
  vi.stubGlobal('window', {
    __ModuleLoader__: {
      load(options: LoaderOptions): void {
        options.factory((name) => {
          if (name === 'react') return fakeReact
          throw new Error(`unexpected client require: ${name}`)
        })
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

afterAll(() => {
  vi.unstubAllGlobals()
})

function isElement(value: unknown): value is ElementNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    'props' in value &&
    'children' in value
  )
}

function elementOf(value: unknown): ElementNode {
  if (!isElement(value)) throw new Error('expected a rendered element')
  return value
}

function textOf(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map((child) => textOf(child)).join('')
  if (isElement(value)) return textOf(value.children)
  return ''
}

describe('scalarText', () => {
  it('keeps strings unchanged', () => {
    expect(scalarText('forgeloop')).toBe('forgeloop')
    expect(scalarText('')).toBe('')
  })

  it('stringifies numbers and booleans', () => {
    expect(scalarText(0)).toBe('0')
    expect(scalarText(42)).toBe('42')
    expect(scalarText(-1.5)).toBe('-1.5')
    expect(scalarText(true)).toBe('true')
    expect(scalarText(false)).toBe('false')
  })

  it('renders the dash placeholder for nullish and structured values', () => {
    expect(scalarText(undefined)).toBe('—')
    expect(scalarText(null)).toBe('—')
    expect(scalarText({ value: 1 })).toBe('—')
    expect(scalarText(['value'])).toBe('—')
    expect(scalarText(Symbol('value'))).toBe('—')
  })
})

it('uses a placeholder for a missing commit and retains a short hash as supplied', () => {
  expect(shortCommitId(null)).toBe('—')
  expect(shortCommitId(undefined)).toBe('—')
  expect(shortCommitId('abc123')).toBe('abc123')
  expect(shortCommitId('abcdef1234567890')).toBe('abcdef12')
})

describe('shortSha', () => {
  it('renders the dash placeholder for empty values', () => {
    expect(shortSha(undefined)).toBe('—')
    expect(shortSha(null)).toBe('—')
    expect(shortSha('')).toBe('—')
    expect(shortSha(0)).toBe('—')
  })

  it('keeps values of at most sixteen characters unchanged', () => {
    expect(shortSha('0123456789abcdef')).toBe('0123456789abcdef')
    expect(shortSha(123)).toBe('123')
    expect(shortSha(true)).toBe('true')
  })

  it('ellipsizes values longer than sixteen characters', () => {
    expect(shortSha('0123456789abcdef0')).toBe('0123456789abcdef…')
    expect(shortSha('0123456789abcdef-fedcba9876543210')).toBe('0123456789abcdef…')
  })
})

describe('formatMoment', () => {
  it('renders the dash placeholder for empty values', () => {
    expect(formatMoment(undefined)).toBe('—')
    expect(formatMoment(null)).toBe('—')
    expect(formatMoment('')).toBe('—')
    expect(formatMoment(0)).toBe('—')
    expect(formatMoment(false)).toBe('—')
  })

  it('keeps unparsable text as written', () => {
    expect(formatMoment('not-a-date')).toBe('not-a-date')
    expect(formatMoment('2026-13-45T99:99:99Z')).toBe('2026-13-45T99:99:99Z')
    expect(formatMoment(true)).toBe('true')
  })

  it('formats parseable timestamps into distinct locale strings', () => {
    const first = formatMoment('2020-01-01T00:00:00.000Z')
    const second = formatMoment('2021-06-15T12:30:00.000Z')
    expect(first).not.toBe('—')
    expect(first).not.toBe('2020-01-01T00:00:00.000Z')
    expect(first).not.toBe(second)
  })

  it('does not read numeric values as epoch milliseconds', () => {
    expect(formatMoment(1623760200000)).toBe('1623760200000')
  })

  it('does not special-case Date instances', () => {
    expect(formatMoment(new Date('2021-06-15T12:30:00.000Z'))).toBe('—')
  })
})

describe('heartbeatStale', () => {
  beforeAll(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  })

  afterAll(() => {
    vi.useRealTimers()
  })

  afterEach(() => {
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  })

  it('treats missing heartbeats as fresh', () => {
    expect(heartbeatStale(undefined)).toBe(false)
    expect(heartbeatStale('')).toBe(false)
  })

  it('treats unparsable heartbeats as fresh', () => {
    expect(heartbeatStale('not-a-date')).toBe(false)
  })

  it('flags heartbeats older than sixty seconds', () => {
    expect(heartbeatStale('2025-12-31T23:58:00.000Z')).toBe(true)
    expect(heartbeatStale(new Date('2025-12-31T23:58:00.000Z'))).toBe(true)
    expect(heartbeatStale('2025-12-31T23:58:59.999Z')).toBe(true)
  })

  it('keeps heartbeats within sixty seconds fresh', () => {
    expect(heartbeatStale('2025-12-31T23:59:30.000Z')).toBe(false)
    expect(heartbeatStale(new Date('2025-12-31T23:59:30.000Z'))).toBe(false)
    expect(heartbeatStale('2025-12-31T23:59:00.000Z')).toBe(false)
    expect(heartbeatStale('2026-01-01T00:05:00.000Z')).toBe(false)
  })
})

describe('Chip', () => {
  it('renders a span with the idle tone by default', () => {
    const chip = elementOf(Chip({ children: '待处理' }))
    expect(chip.type).toBe('span')
    expect(chip.props['className']).toBe('flb-chip')
    expect(chip.props['data-tone']).toBe('idle')
    expect(chip.children).toEqual(['待处理'])
  })

  it('keeps an explicit tone', () => {
    expect(elementOf(Chip({ tone: 'warn', children: '心跳' })).props['data-tone']).toBe('warn')
  })

  it('falls back to the idle tone for an empty tone', () => {
    expect(elementOf(Chip({ tone: '', children: null })).props['data-tone']).toBe('idle')
  })
})

describe('changeList', () => {
  const t = (key: string) => key

  it('renders nothing without ids', () => {
    expect(changeList(t, '新增', undefined)).toBeNull()
    expect(changeList(t, '新增', [])).toBeNull()
  })

  it('renders a labeled list joined by the Chinese separator', () => {
    const list = elementOf(changeList(t, '新增', ['AC-1', 'AC-2']))
    expect(list.type).toBe('div')
    expect(list.props['key']).toBe('新增')
    expect(textOf(list)).toBe('新增：AC-1、AC-2')
  })
})
