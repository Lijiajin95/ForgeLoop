import { beforeAll, describe, expect, it } from 'vitest'

import { ArchitectureObservations } from '../src/client/parts/architecture-observations'

interface ElementNode {
  type: string | ((props: Record<string, unknown>) => unknown)
  props: Record<string, unknown>
  children: unknown[]
}

const fakeReact = {
  createElement(
    type: ElementNode['type'],
    props: Record<string, unknown> | null,
    ...children: unknown[]
  ): ElementNode {
    return { type, props: props ?? {}, children }
  },
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: {
      __ModuleLoader__: {
        load(options: { factory: (require: (name: string) => unknown) => unknown }) {
          options.factory((name) => {
            if (name === 'react') return fakeReact
            throw new Error(`客户端模块只允许 require('react')，收到 ${name}`)
          })
        },
      },
    },
  })
  await import('../src/client/parts/zzzz-register.ts')
})

type ObservationView = ReliabilityContract.ArchitectureObservationView
type ObservationValue = ObservationView['values'][number]

const SHA = 'abcdef1234567890abcdef1234567890abcdef12'
const OTHER_SHA = '1234567890abcdef1234567890abcdef12345678'
const FROM = '2026-11-30T08:00:00.000Z'
const TO = '2026-12-01T08:00:00.000Z'

function ratioValue(overrides: Partial<ObservationValue> = {}): ObservationValue {
  return {
    label: ['私有引用比例', 'Private-reference share'],
    value: 0.25,
    numerator: 2,
    denominator: 8,
    unit: 'ratio',
    ...overrides,
  }
}

function observation(overrides: Partial<ObservationView> = {}): ObservationView {
  return {
    key: 'boundary-leaks',
    scope: 'commit',
    population: ['具有边界归属的跨界引用', 'Cross-boundary references with ownership'],
    status: 'measured',
    state: 'measured',
    completeness: 'complete',
    sources: ['git:scan-1'],
    cohort: 'commit-cohort',
    commit: SHA,
    from: FROM,
    to: TO,
    samples: 2,
    exclusions: [],
    values: [ratioValue()],
    ...overrides,
  }
}

function traceability(overrides: Partial<ObservationView> = {}): ObservationView {
  return observation({
    key: 'traceability',
    scope: 'task',
    population: ['可审计的执行实例', 'Auditable execution instances'],
    commit: null,
    cohort: 'all-delivered',
    from: null,
    samples: 3,
    values: [
      {
        label: ['证据完整关联率', 'Complete traceability rate'],
        value: 0,
        numerator: 0,
        denominator: 3,
        unit: 'ratio',
      },
      {
        label: ['无法关联的记录', 'Unmatched records'],
        value: 0,
        numerator: null,
        denominator: 3,
        unit: 'count',
      },
    ],
    ...overrides,
  })
}

function render(
  readings: readonly ObservationView[],
  options: { readonly language?: 0 | 1; readonly selected?: string } = {},
): ElementNode {
  const rendered: unknown = ArchitectureObservations({
    readings,
    language: options.language ?? 0,
    selected: options.selected,
  })
  if (!isElement(rendered))
    throw new Error('expected the observations section to render an element')
  return rendered
}

function isElement(node: unknown): node is ElementNode {
  return (
    typeof node === 'object' &&
    node !== null &&
    'type' in node &&
    'props' in node &&
    'children' in node
  )
}

function childNodes(node: ElementNode): unknown[] {
  if (typeof node.type === 'function') {
    return [node.type({ ...node.props, children: node.children })]
  }
  return node.children
}

function walk(node: unknown, found: ElementNode[]): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, found)
    return
  }
  if (!isElement(node)) return
  found.push(node)
  for (const child of childNodes(node)) walk(child, found)
}

function elementsOf(node: unknown): ElementNode[] {
  const found: ElementNode[] = []
  walk(node, found)
  return found
}

function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map((child) => textOf(child)).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!isElement(node)) return ''
  if (typeof node.type === 'function') return textOf(childNodes(node)[0])
  return node.children.map((child) => textOf(child)).join(' ')
}

function classNameOf(element: ElementNode): string {
  const value = element.props['className']
  return typeof value === 'string' ? value : ''
}

function matchingClass(node: unknown, className: string): ElementNode[] {
  return elementsOf(node).filter((element) => classNameOf(element) === className)
}

function oneClass(node: unknown, className: string): ElementNode {
  const found = matchingClass(node, className).at(0)
  if (!found) throw new Error(`缺少 .${className}`)
  return found
}

function propText(element: ElementNode, name: string): string {
  const value = element.props[name]
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return String(value)
  return ''
}

function chipTexts(node: unknown): string[] {
  return matchingClass(node, 'flb-chip').map((element) => textOf(element))
}

describe('architecture observations', () => {
  it('shows numerator, denominator, window and an 8-char commit id with the full SHA in title', () => {
    const node = render([observation()], { language: 1, selected: SHA })
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(propText(row, 'data-observation-state')).toBe('measured')
    expect(chipTexts(row)).toEqual(['Observed'])
    const text = textOf(row)
    expect(text).toContain('Encapsulation leaks and public-entry share')
    expect(text).toContain('25.0%')
    expect(text).toContain('Numerator 2 / Denominator 8')
    expect(text).toContain('Observation window')
    expect(text).toContain(new Date(FROM).toLocaleString())
    expect(text).toContain(new Date(TO).toLocaleString())
    expect(text).toContain('Samples 2')
    const code = elementsOf(row).find(
      (element) => element.type === 'code' && propText(element, 'title') === SHA,
    )
    expect(code).toBeDefined()
    expect(textOf(code)).toBe('abcdef12')
  })

  it('shows an open-ended window as through the end moment', () => {
    const node = render([traceability({ status: 'measured' })], { language: 1 })
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(textOf(row)).toContain('Observation window Through ' + new Date(TO).toLocaleString())
  })

  it('shows missing evidence without a value list', () => {
    const node = render(
      [
        observation({
          status: 'missing',
          state: 'missing',
          completeness: 'missing',
          samples: 0,
          values: [ratioValue({ value: null, numerator: null, denominator: 0 })],
        }),
      ],
      { language: 1, selected: SHA },
    )
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(propText(row, 'data-observation-state')).toBe('missing')
    expect(chipTexts(row)).toEqual(['Awaiting eligible samples'])
    expect(textOf(row)).toContain(
      'Requires component ownership, approved entry points and declared private resources.',
    )
    expect(matchingClass(row, 'flb-arch-values')).toHaveLength(0)
    expect(textOf(row)).not.toContain('Numerator')
    expect(textOf(row)).not.toContain('No applicable samples')
  })

  it('distinguishes no applicable samples from missing evidence and still shows zero denominators', () => {
    const node = render(
      [
        observation({
          status: 'missing',
          state: 'no-applicable-samples',
          completeness: 'partial',
          samples: 0,
          exclusions: [{ reason: 'no-final-commit', count: 3 }],
          values: [ratioValue({ value: null, numerator: null, denominator: 0 })],
        }),
      ],
      { language: 1, selected: SHA },
    )
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(propText(row, 'data-observation-state')).toBe('no-applicable-samples')
    expect(chipTexts(row)).toEqual(['No applicable samples'])
    const text = textOf(row)
    expect(text).toContain('Evidence batches exist, but no sample applies in this window.')
    expect(text).not.toContain('Awaiting eligible samples')
    expect(text).toContain('Denominator 0')
    expect(text).toContain('Exclusion reasons')
    expect(text).toMatch(/no-final-commit\s+×\s+3/)
  })

  it('shows a measured zero value instead of missing evidence', () => {
    const node = render([traceability()], { language: 1 })
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(propText(row, 'data-observation-state')).toBe('measured')
    expect(chipTexts(row)).toEqual(['Observed · zero'])
    const text = textOf(row)
    expect(text).toContain('Observed zero; this is not missing evidence.')
    expect(text).toContain('0.0%')
    expect(text).toContain('Numerator 0 / Denominator 3')
    expect(text).toContain('Denominator 3')
    expect(text).not.toContain('Numerator —')
    expect(text).not.toContain('Awaiting eligible samples')
    expect(text).not.toContain('No applicable samples')
    const zero = elementsOf(row).find((element) => element.props['data-observed-zero'] === 'true')
    expect(zero).toBeDefined()
    expect(textOf(zero)).toBe('0.0%')
  })

  it('shows partial evidence alongside the measured state', () => {
    const node = render(
      [observation({ status: 'partial', state: 'measured', completeness: 'partial' })],
      {
        language: 1,
        selected: SHA,
      },
    )
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(chipTexts(row)).toEqual(['Observed', 'Partial evidence'])
    expect(textOf(row)).toContain('25.0%')
    expect(textOf(row)).not.toContain('Observed · zero')
  })

  it('shows evidence completeness for partial and complete batches', () => {
    const partial = render([observation({ status: 'partial', completeness: 'partial' })], {
      language: 1,
      selected: SHA,
    })
    const partialRow = oneClass(partial, 'flb-arch-observed-row')
    expect(propText(partialRow, 'data-observation-completeness')).toBe('partial')
    expect(chipTexts(partialRow)).toEqual(['Observed', 'Partial evidence'])
    expect(textOf(partialRow)).toContain('Completeness Partial')

    const complete = render([observation({ completeness: 'complete' })], {
      language: 1,
      selected: SHA,
    })
    const completeRow = oneClass(complete, 'flb-arch-observed-row')
    expect(propText(completeRow, 'data-observation-completeness')).toBe('complete')
    expect(chipTexts(completeRow)).toEqual(['Observed'])
    expect(textOf(completeRow)).toContain('Completeness Complete')
  })

  it('lists exclusion reasons with counts and Chinese labels', () => {
    const node = render(
      [
        observation({
          status: 'partial',
          state: 'measured',
          completeness: 'partial',
          exclusions: [
            { reason: 'no-artifact', count: 2 },
            { reason: 'wrong-version', count: 1 },
          ],
        }),
      ],
      { language: 0, selected: SHA },
    )
    const row = oneClass(node, 'flb-arch-observed-row')
    expect(chipTexts(row)).toEqual(['已观测', '部分证据'])
    const text = textOf(row)
    expect(text).toContain('分子 2 / 分母 8')
    expect(text).toContain('观察窗口')
    expect(text).toContain('排除原因')
    expect(text).toMatch(/no-artifact\s+×\s+2/)
    expect(text).toMatch(/wrong-version\s+×\s+1/)
    const items = matchingClass(row, 'flb-arch-exclusions-list')[0]
    expect(items).toBeDefined()
    expect(elementsOf(items).filter((element) => element.type === 'li')).toHaveLength(2)
  })

  it('renders only the selected commit evidence and reports a missing selection', () => {
    const selected = observation()
    const other = observation({
      commit: OTHER_SHA,
      values: [ratioValue({ value: 0.75, numerator: 6, denominator: 8 })],
    })

    const chosen = render([other, selected], { language: 1, selected: SHA })
    expect(textOf(chosen)).toContain('25.0%')
    expect(textOf(chosen)).not.toContain('75.0%')
    expect(textOf(chosen)).not.toContain('No evidence for the selected commit')

    const missing = render([other], { language: 1, selected: SHA })
    const row = oneClass(missing, 'flb-arch-observed-row')
    expect(chipTexts(row)).toEqual(['Awaiting eligible samples'])
    expect(propText(row, 'data-observation-state')).toBe('missing')
    expect(textOf(row)).toContain('No evidence for the selected commit')
    expect(textOf(row)).not.toContain('75.0%')
    expect(matchingClass(row, 'flb-arch-values')).toHaveLength(0)
  })

  it('counts only measured rows in the group summary', () => {
    const measured = traceability({ key: 'task-impact', values: [ratioValue()] })
    const noSamples = traceability({
      status: 'missing',
      state: 'no-applicable-samples',
      samples: 0,
      values: [ratioValue({ value: null, numerator: null, denominator: 0 })],
    })
    const node = render([measured, noSamples], { language: 1 })
    const group = oneClass(node, 'flb-arch-observed-group')
    expect(textOf(group)).toContain('1/2')
  })
})
