import { expect, it } from 'vitest'
import {
  COMPLEXITY_ALGORITHM,
  COMPLEXITY_THRESHOLD_SOURCES,
  DEFAULT_COMPLEXITY_THRESHOLDS,
  aggregateComplexity,
  applyGraphComplexity,
  complexityGrowth,
  graphComplexity,
  measureFileComplexity,
  measureFilesComplexity,
  numericDistribution,
  type ComplexityGraphNode,
  type FileComplexity,
  type FunctionComplexity,
  type FunctionKind,
} from '../../../scripts/ts/support/architecture-complexity.ts'

function sourceOf(lines: readonly string[]): string {
  return lines.join('\n')
}

function measure(source: string, path = 'sample.ts'): FileComplexity {
  return measureFileComplexity(path, source)
}

function functionOf(file: FileComplexity, name: string, kind?: FunctionKind): FunctionComplexity {
  const found = file.functions.find(
    (candidate) => candidate.name === name && (kind === undefined || candidate.kind === kind),
  )
  if (found === undefined) throw new Error('missing function: ' + name)
  return found
}

function repeatedIfs(count: number): string {
  const guards = Array.from(
    { length: count },
    (_, index) => '  if (x === ' + index + ') return ' + index,
  )
  return ['function guarded(x: number): number {', ...guards, '  return -1', '}'].join('\n')
}

function percentileSource(): string {
  const chunks: string[] = []
  for (let count = 0; count < 10; count += 1) {
    const guards = Array.from(
      { length: count },
      (_, index) => '  if (x === ' + index + ') return ' + index,
    )
    chunks.push(
      ['function f' + count + '(x: number): number {', ...guards, '  return -1', '}'].join('\n'),
    )
  }
  return chunks.join('\n\n')
}

const appSource = sourceOf([
  'function start(x: number): number {',
  '  if (x > 0) return 1',
  '  if (x < 0) return -1',
  '  return 0',
  '}',
])

const domainSource = sourceOf([
  'function classify(x: number): number {',
  '  if (x > 0) return 1',
  '  if (x < 0) return -1',
  '  if (x === 0) return 0',
  '  return 2',
  '}',
])

const utilSource = 'const bump = (x: number) => x + 1'

const aggregateGraph: readonly ComplexityGraphNode[] = [
  { path: 'src/app.ts', layer: 'entry', dependsOn: ['src/domain.ts', 'src/util.ts'] },
  { path: 'src/domain.ts', layer: 'domain', dependsOn: ['src/util.ts'] },
  { path: 'src/util.ts', layer: 'domain', dependsOn: [] },
]

const aggregateFiles: readonly FileComplexity[] = [
  measureFileComplexity('src/app.ts', appSource),
  measureFileComplexity('src/domain.ts', domainSource),
  measureFileComplexity('src/util.ts', utilSource),
]

it('measures a simple function with base cyclomatic complexity one', () => {
  const file = measure(
    sourceOf(['function add(a: number, b: number): number {', '  return a + b', '}']),
  )
  expect(file.functionCount).toBe(1)
  expect(file.sloc).toBe(3)
  expect(file.totalLines).toBe(3)
  expect(file.functions[0]).toMatchObject({
    name: 'add',
    kind: 'function',
    async: false,
    line: 1,
    endLine: 3,
    sloc: 3,
    parameterCount: 2,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    conditionalBranchCount: 0,
    maxNestingDepth: 0,
    returnPathCount: 1,
    tryCatchCount: 0,
    directCallCount: 0,
    internalStateMutationCount: 0,
    huge: false,
    highComplexity: false,
    highCognitive: false,
  })
  expect(file.cyclomatic).toMatchObject({
    count: 1,
    sum: 1,
    min: 1,
    median: 1,
    p90: 1,
    p95: 1,
    max: 1,
  })
  expect(file.cognitive).toMatchObject({
    count: 1,
    sum: 0,
    min: 0,
    median: 0,
    p90: 0,
    p95: 0,
    max: 0,
  })
})

it('counts if/else branches and adds a flat cognitive increment for else', () => {
  const file = measure(
    sourceOf([
      'function classify(value: number): string {',
      '  if (value > 0) {',
      "    return 'positive'",
      '  } else {',
      "    return 'non-positive'",
      '  }',
      '}',
    ]),
  )
  expect(functionOf(file, 'classify')).toMatchObject({
    cyclomaticComplexity: 2,
    conditionalBranchCount: 1,
    cognitiveComplexity: 2,
    maxNestingDepth: 1,
    returnPathCount: 2,
    sloc: 7,
    line: 1,
    endLine: 7,
  })
})

it('treats else-if as flat nesting and counts a plain else once', () => {
  const file = measure(
    sourceOf([
      'function sign(n: number): number {',
      '  if (n < 0) return -1',
      '  else if (n > 0) return 1',
      '  else return 0',
      '}',
    ]),
  )
  expect(functionOf(file, 'sign')).toMatchObject({
    cyclomaticComplexity: 3,
    conditionalBranchCount: 2,
    cognitiveComplexity: 3,
    maxNestingDepth: 1,
    returnPathCount: 3,
  })
})

it('counts non-default switch cases but not switch itself or default', () => {
  const file = measure(
    sourceOf([
      'function label(code: number): string {',
      '  switch (code) {',
      '    case 1:',
      "      return 'one'",
      '    case 2:',
      '    case 3:',
      "      return 'few'",
      '    default:',
      "      return 'many'",
      '  }',
      '}',
    ]),
  )
  expect(functionOf(file, 'label')).toMatchObject({
    cyclomaticComplexity: 4,
    conditionalBranchCount: 3,
    cognitiveComplexity: 4,
    maxNestingDepth: 1,
    returnPathCount: 3,
    sloc: 11,
  })
  const onlyDefault = measure(
    sourceOf([
      'function onlyDefault(code: number): string {',
      '  switch (code) {',
      '    default:',
      "      return 'x'",
      '  }',
      '}',
    ]),
  )
  expect(functionOf(onlyDefault, 'onlyDefault')).toMatchObject({
    cyclomaticComplexity: 1,
    conditionalBranchCount: 0,
    cognitiveComplexity: 1,
  })
})

it('counts ternary and logical operators and collapses same-operator cognitive sequences', () => {
  const file = measure(
    sourceOf([
      'function flags(a: boolean, b: boolean, c: boolean): number {',
      '  const value = a && b ? 1 : 0',
      '  return a || (b && c) ? value + 1 : value',
      '}',
    ]),
  )
  expect(functionOf(file, 'flags')).toMatchObject({
    cyclomaticComplexity: 6,
    conditionalBranchCount: 5,
    cognitiveComplexity: 5,
    maxNestingDepth: 0,
    returnPathCount: 1,
  })
  const chain = measure(
    sourceOf([
      'function chain(a: boolean, b: boolean, c: boolean): boolean {',
      '  return a && b && c',
      '}',
    ]),
  )
  expect(functionOf(chain, 'chain')).toMatchObject({
    cyclomaticComplexity: 3,
    conditionalBranchCount: 2,
    cognitiveComplexity: 1,
  })
  const mixed = measure(
    sourceOf([
      'function mixed(a: boolean, b: boolean, c: boolean): boolean {',
      '  return a && b || c',
      '}',
    ]),
  )
  expect(functionOf(mixed, 'mixed')).toMatchObject({
    cyclomaticComplexity: 3,
    conditionalBranchCount: 2,
    cognitiveComplexity: 2,
  })
})

it('counts for, for-of, while and do-while loops plus nesting', () => {
  const file = measure(
    sourceOf([
      'function total(items: number[]): number {',
      '  let sum = 0',
      '  for (let i = 0; i < items.length; i++) {',
      '    sum += items[i]',
      '  }',
      '  for (const item of items) {',
      '    if (item > 0) sum += item',
      '  }',
      '  let index = 0',
      '  while (index < 2) {',
      '    index++',
      '  }',
      '  do {',
      '    index--',
      '  } while (index > 0)',
      '  return sum',
      '}',
    ]),
  )
  expect(functionOf(file, 'total')).toMatchObject({
    cyclomaticComplexity: 6,
    conditionalBranchCount: 5,
    cognitiveComplexity: 6,
    maxNestingDepth: 2,
    returnPathCount: 1,
    parameterCount: 1,
    internalStateMutationCount: 0,
    sloc: 17,
  })
})

it('counts try/catch branches, nesting and try statements', () => {
  const file = measure(
    sourceOf([
      'function parse(text: string): number {',
      '  try {',
      '    return Number(text)',
      '  } catch {',
      '    return -1',
      '  }',
      '}',
    ]),
  )
  expect(functionOf(file, 'parse')).toMatchObject({
    cyclomaticComplexity: 2,
    conditionalBranchCount: 1,
    cognitiveComplexity: 1,
    maxNestingDepth: 1,
    tryCatchCount: 1,
    returnPathCount: 2,
    directCallCount: 1,
    sloc: 7,
  })
  const nested = measure(
    sourceOf([
      'function nested(): number {',
      '  try {',
      '    try {',
      '      return 1',
      '    } catch {',
      '      return 2',
      '    }',
      '  } catch {',
      '    return 3',
      '  }',
      '}',
    ]),
  )
  expect(functionOf(nested, 'nested')).toMatchObject({
    cyclomaticComplexity: 3,
    conditionalBranchCount: 2,
    cognitiveComplexity: 3,
    maxNestingDepth: 2,
    tryCatchCount: 2,
    returnPathCount: 3,
  })
})

it('measures nested functions separately and never double-counts them into the parent', () => {
  const file = measure(
    sourceOf([
      'function outer(items: number[]): number {',
      '  let total = 0',
      '  function inner(value: number): number {',
      '    if (value > 0) return value',
      '    return 0',
      '  }',
      '  const add = (value: number) => total + inner(value)',
      '  items.forEach((item) => {',
      '    total += add(item)',
      '  })',
      '  return total',
      '}',
    ]),
  )
  expect(file.functionCount).toBe(4)
  expect(file.functions.map((fn) => fn.name)).toEqual(['outer', 'inner', 'add', '<anonymous@8>'])
  expect(functionOf(file, 'outer')).toMatchObject({
    kind: 'function',
    sloc: 12,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    conditionalBranchCount: 0,
    maxNestingDepth: 0,
    returnPathCount: 1,
    directCallCount: 1,
    internalStateMutationCount: 0,
  })
  expect(functionOf(file, 'inner')).toMatchObject({
    kind: 'function',
    line: 3,
    endLine: 6,
    sloc: 4,
    cyclomaticComplexity: 2,
    cognitiveComplexity: 1,
    maxNestingDepth: 1,
    returnPathCount: 2,
  })
  expect(functionOf(file, 'add')).toMatchObject({
    kind: 'arrow',
    line: 7,
    endLine: 7,
    sloc: 1,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    returnPathCount: 1,
    directCallCount: 1,
    internalStateMutationCount: 0,
  })
  expect(functionOf(file, '<anonymous@8>')).toMatchObject({
    kind: 'arrow',
    line: 8,
    endLine: 10,
    sloc: 3,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    returnPathCount: 0,
    directCallCount: 1,
    internalStateMutationCount: 1,
  })
  expect(file.cyclomatic.sum).toBe(5)
  expect(file.cognitive.sum).toBe(1)
})

it('measures arrow functions, expression bodies and callbacks', () => {
  const file = measure(
    sourceOf([
      'const double = (value: number): number => value * 2',
      'const classify = (value: number): number => (value > 0 ? 1 : 0)',
      'const list = [1, 2].map((item) => item + 1)',
    ]),
  )
  expect(file.functionCount).toBe(3)
  expect(functionOf(file, 'double')).toMatchObject({
    kind: 'arrow',
    line: 1,
    sloc: 1,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    returnPathCount: 1,
    maxNestingDepth: 0,
  })
  expect(functionOf(file, 'classify')).toMatchObject({
    kind: 'arrow',
    line: 2,
    cyclomaticComplexity: 2,
    conditionalBranchCount: 1,
    cognitiveComplexity: 1,
    returnPathCount: 1,
  })
  expect(functionOf(file, '<anonymous@3>')).toMatchObject({
    kind: 'arrow',
    line: 3,
    sloc: 1,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    returnPathCount: 1,
  })
})

it('measures class field arrows as their own functions outside the enclosing function', () => {
  const file = measure(
    sourceOf([
      'function factory(): number {',
      '  class Inner {',
      '    private handler = (x: number): number => {',
      '      if (x > 0) return x',
      '      return 0',
      '    }',
      '    run(): number {',
      '      return this.handler(1)',
      '    }',
      '  }',
      '  return new Inner().run()',
      '}',
    ]),
  )
  expect(file.functionCount).toBe(3)
  expect(file.functions.map((fn) => fn.name)).toEqual(['factory', 'handler', 'Inner.run'])
  expect(functionOf(file, 'factory')).toMatchObject({
    sloc: 12,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    maxNestingDepth: 0,
    returnPathCount: 1,
    directCallCount: 1,
  })
  expect(functionOf(file, 'handler')).toMatchObject({
    kind: 'arrow',
    line: 3,
    endLine: 6,
    sloc: 4,
    cyclomaticComplexity: 2,
    cognitiveComplexity: 1,
    maxNestingDepth: 1,
    returnPathCount: 2,
  })
  expect(functionOf(file, 'Inner.run', 'method')).toMatchObject({
    line: 7,
    endLine: 9,
    sloc: 3,
    cyclomaticComplexity: 1,
    returnPathCount: 1,
    directCallCount: 1,
  })
})

it('measures class methods, constructors, getters and setters with this-state mutations', () => {
  const file = measure(
    sourceOf([
      'class Counter {',
      '  private value = 0',
      '',
      '  constructor(initial: number) {',
      '    this.value = initial',
      '  }',
      '',
      '  get current(): number {',
      '    return this.value',
      '  }',
      '',
      '  set current(next: number) {',
      '    this.value = next',
      '  }',
      '',
      '  increment(): number {',
      '    if (this.value < 10) {',
      '      this.value++',
      '    }',
      '    return this.value',
      '  }',
      '}',
    ]),
  )
  expect(file.functionCount).toBe(4)
  expect(file.classCount).toBe(1)
  expect(file.sloc).toBe(18)
  expect(functionOf(file, 'Counter.constructor', 'constructor')).toMatchObject({
    line: 4,
    endLine: 6,
    sloc: 3,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    cognitiveComplexity: 0,
    returnPathCount: 0,
    internalStateMutationCount: 1,
  })
  expect(functionOf(file, 'Counter.current', 'getter')).toMatchObject({
    line: 8,
    endLine: 10,
    sloc: 3,
    parameterCount: 0,
    cyclomaticComplexity: 1,
    returnPathCount: 1,
    internalStateMutationCount: 0,
  })
  expect(functionOf(file, 'Counter.current', 'setter')).toMatchObject({
    line: 12,
    endLine: 14,
    sloc: 3,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    returnPathCount: 0,
    internalStateMutationCount: 1,
  })
  expect(functionOf(file, 'Counter.increment', 'method')).toMatchObject({
    line: 16,
    endLine: 21,
    sloc: 6,
    parameterCount: 0,
    cyclomaticComplexity: 2,
    cognitiveComplexity: 1,
    conditionalBranchCount: 1,
    maxNestingDepth: 1,
    returnPathCount: 1,
    internalStateMutationCount: 1,
  })
})

it('ignores async/await for complexity and scores optional chaining links', () => {
  const file = measure(
    sourceOf([
      'async function load(url: string): Promise<number> {',
      '  const response = await fetch(url)',
      '  if (!response.ok) {',
      "    throw new Error('failed')",
      '  }',
      '  return response.status',
      '}',
    ]),
  )
  expect(functionOf(file, 'load')).toMatchObject({
    async: true,
    cyclomaticComplexity: 2,
    cognitiveComplexity: 1,
    conditionalBranchCount: 1,
    maxNestingDepth: 1,
    directCallCount: 1,
    returnPathCount: 1,
  })
  const optional = measure(
    sourceOf([
      'function read(input: { value?: { nested?: number } } | null): number {',
      '  return input?.value?.nested ?? 0',
      '}',
      'function run(callback?: (value: number) => void): void {',
      '  callback?.(1)',
      '}',
    ]),
  )
  expect(functionOf(optional, 'read')).toMatchObject({
    cyclomaticComplexity: 4,
    conditionalBranchCount: 3,
    cognitiveComplexity: 3,
    maxNestingDepth: 0,
    returnPathCount: 1,
    directCallCount: 0,
  })
  expect(functionOf(optional, 'run')).toMatchObject({
    cyclomaticComplexity: 2,
    conditionalBranchCount: 1,
    cognitiveComplexity: 1,
    directCallCount: 1,
    returnPathCount: 0,
  })
})

it('returns empty summaries for empty and comment-only files', () => {
  const empty = measure('')
  expect(empty).toMatchObject({
    path: 'sample.ts',
    bytes: 0,
    totalLines: 0,
    sloc: 0,
    functionCount: 0,
    classCount: 0,
    interfaceCount: 0,
    typeAliasCount: 0,
    publicExports: 0,
    maxNestingDepth: 0,
    hugeFunctionCount: 0,
    hugeFunctionRatio: null,
    highComplexityFunctionCount: 0,
    highComplexityFunctionRatio: null,
    fanIn: null,
    fanOut: null,
    transitiveImpactedFiles: null,
    layer: null,
  })
  expect(empty.cyclomatic).toEqual({
    count: 0,
    sum: 0,
    min: null,
    mean: null,
    median: null,
    p90: null,
    p95: null,
    max: null,
  })
  expect(empty.cognitive).toEqual(empty.cyclomatic)
  expect(empty.functions).toEqual([])
  const comments = measure('// only a comment\n\n/* block\ncomment */')
  expect(comments.sloc).toBe(0)
  expect(comments.totalLines).toBe(4)
  expect(comments.functionCount).toBe(0)
})

it('counts classes, interfaces, type aliases, exports and skips type-only signatures', () => {
  const file = measure(
    sourceOf([
      'export interface Shape {',
      '  area(): number',
      '}',
      '',
      'export type ID = string | number',
      '',
      'export class Circle implements Shape {',
      '  constructor(private radius: number) {}',
      '  area(): number {',
      '    return Math.round(Math.PI * this.radius * this.radius)',
      '  }',
      '}',
    ]),
  )
  expect(file).toMatchObject({
    classCount: 1,
    interfaceCount: 1,
    typeAliasCount: 1,
    publicExports: 3,
    functionCount: 2,
  })
  expect(functionOf(file, 'Circle.constructor', 'constructor')).toMatchObject({
    line: 8,
    endLine: 8,
    sloc: 1,
    parameterCount: 1,
    cyclomaticComplexity: 1,
    internalStateMutationCount: 0,
  })
  expect(functionOf(file, 'Circle.area', 'method')).toMatchObject({
    line: 9,
    endLine: 11,
    sloc: 3,
    cyclomaticComplexity: 1,
    returnPathCount: 1,
    directCallCount: 1,
  })
})

it('classifies huge and high-complexity functions at the documented thresholds', () => {
  const hugeBody = Array.from({ length: 61 }, (_, index) => '  const value' + index + ' = ' + index)
  const hugeSource = ['function huge(): number {', ...hugeBody, '  return value60', '}'].join('\n')
  const file = measure([repeatedIfs(12), hugeSource].join('\n\n'))
  expect(file.functionCount).toBe(2)
  expect(functionOf(file, 'guarded')).toMatchObject({
    cyclomaticComplexity: 13,
    cognitiveComplexity: 12,
    sloc: 15,
    huge: false,
    highComplexity: true,
    highCognitive: false,
  })
  expect(functionOf(file, 'huge')).toMatchObject({
    sloc: 64,
    cyclomaticComplexity: 1,
    huge: true,
    highComplexity: false,
  })
  expect(file.hugeFunctionCount).toBe(1)
  expect(file.hugeFunctionRatio).toBe(0.5)
  expect(file.highComplexityFunctionCount).toBe(1)
  expect(file.highComplexityFunctionRatio).toBe(0.5)
  expect(file.highCognitiveFunctionCount).toBe(0)
  expect(file.highCognitiveFunctionRatio).toBe(0)
})

it('applies threshold boundaries strictly and allows overrides', () => {
  const sixtyBody = Array.from(
    { length: 57 },
    (_, index) => '  const value' + index + ' = ' + index,
  )
  const sixty = ['function sixty(): number {', ...sixtyBody, '  return value56', '}'].join('\n')
  const boundary = measure(sixty)
  expect(functionOf(boundary, 'sixty')).toMatchObject({ sloc: 60, huge: false })
  expect(boundary.hugeFunctionCount).toBe(0)
  const highCognitive = measure(repeatedIfs(16))
  expect(functionOf(highCognitive, 'guarded')).toMatchObject({
    cyclomaticComplexity: 17,
    cognitiveComplexity: 16,
    highComplexity: true,
    highCognitive: true,
  })
  expect(highCognitive.highCognitiveFunctionCount).toBe(1)
  expect(highCognitive.highCognitiveFunctionRatio).toBe(1)
  const overridden = measureFileComplexity('guarded.ts', repeatedIfs(12), {
    thresholds: { highCyclomatic: 13, highCognitive: 12, hugeFunctionSloc: 15 },
  })
  expect(overridden.highComplexityFunctionCount).toBe(0)
  expect(overridden.highComplexityFunctionRatio).toBe(0)
  expect(overridden.hugeFunctionCount).toBe(0)
})

it('reports exact nearest-rank medians, P90, P95 and sums', () => {
  const file = measure(percentileSource())
  expect(file.functionCount).toBe(10)
  expect(file.cyclomatic).toEqual({
    count: 10,
    sum: 55,
    min: 1,
    mean: 5.5,
    median: 5.5,
    p90: 9,
    p95: 10,
    max: 10,
  })
  expect(file.cognitive).toEqual({
    count: 10,
    sum: 45,
    min: 0,
    mean: 4.5,
    median: 4.5,
    p90: 8,
    p95: 9,
    max: 9,
  })
  expect(numericDistribution([4, 1, 3, 2])).toEqual({
    count: 4,
    sum: 10,
    min: 1,
    mean: 2.5,
    median: 2.5,
    p90: 4,
    p95: 4,
    max: 4,
  })
  const twenty = numericDistribution(Array.from({ length: 20 }, (_, index) => index + 1))
  expect(twenty).toMatchObject({ median: 10.5, p90: 18, p95: 19, max: 20 })
  expect(numericDistribution([])).toEqual({
    count: 0,
    sum: 0,
    min: null,
    mean: null,
    median: null,
    p90: null,
    p95: null,
    max: null,
  })
})

it('counts public exports by exported name rather than by statement', () => {
  const file = measure(
    sourceOf([
      'export function run(): void {}',
      'export const alpha = 1, beta = 2',
      'export interface Options { readonly size: number }',
      "export type Mode = 'fast' | 'slow'",
      'export class Service {}',
      'export default 42',
      'export { alpha as a }',
      "export * from './other'",
      'interface Hidden {}',
    ]),
  )
  expect(file.publicExports).toBe(9)
  expect(file.classCount).toBe(1)
  expect(file.interfaceCount).toBe(2)
  expect(file.typeAliasCount).toBe(1)
  expect(file.functionCount).toBe(1)
})

it('counts effective code lines and excludes blank or comment-only lines', () => {
  const file = measure(
    sourceOf([
      '// leading comment',
      'function noop(): void {',
      '  // inside comment',
      '',
      '  const value = 1 /* trailing */',
      '',
      '  void value',
      '}',
    ]),
  )
  expect(file.totalLines).toBe(8)
  expect(file.sloc).toBe(4)
  expect(file.bytes).toBeGreaterThan(0)
  expect(functionOf(file, 'noop')).toMatchObject({ line: 2, endLine: 8, sloc: 4 })
  const block = measure(
    sourceOf(['function block(): number {', '  /*', '   * comment', '   */', '  return 1', '}']),
  )
  expect(block.sloc).toBe(3)
  expect(functionOf(block, 'block').sloc).toBe(3)
})

it('counts statically identifiable internal state mutations only', () => {
  const file = measure(
    sourceOf([
      'let moduleCounter = 0',
      'const registry = { hits: 0 }',
      'class Tracker {',
      '  private count = 0',
      '  private pending = 0',
      '  record(delta: number): void {',
      '    let local = 0',
      '    local += delta',
      '    moduleCounter += 1',
      '    registry.hits = registry.hits + 1',
      '    this.count += delta',
      '    this.count++',
      '    const other = { value: 0 }',
      '    other.value = 1',
      '    this.pending = local',
      '    const bump = () => { moduleCounter++ }',
      '    bump()',
      '  }',
      '}',
    ]),
  )
  expect(functionOf(file, 'Tracker.record')).toMatchObject({
    line: 6,
    endLine: 18,
    sloc: 13,
    internalStateMutationCount: 5,
    directCallCount: 1,
    cyclomaticComplexity: 1,
    maxNestingDepth: 0,
  })
  expect(functionOf(file, 'bump')).toMatchObject({
    kind: 'arrow',
    line: 16,
    internalStateMutationCount: 1,
    directCallCount: 0,
  })
  const destructured = measure(
    sourceOf([
      'let first = 0',
      'let second = 0',
      'const target = { a: 0, b: 0 }',
      'class Box {',
      '  private a = 0',
      '  private b = 0',
      '  private c = 0',
      '  private d = 0',
      '  swap(): void {',
      '    ;[this.a, this.b] = [this.b, this.a]',
      '    ;({ x: this.c } = { x: 1 })',
      '    ;[first, second] = [second, first]',
      '    const local = { a: 0 }',
      '    local.a = 1',
      '    target.a = 1',
      '    this.d = 0',
      '  }',
      '}',
    ]),
  )
  expect(functionOf(destructured, 'Box.swap').internalStateMutationCount).toBe(7)
})

it('excludes a this parameter from parameter counts and treats defaults as parameters', () => {
  const file = measure(
    sourceOf([
      'function withDefault(a = 1, b = 2): number {',
      '  return a + b',
      '}',
      'function params(',
      '  this: { value: number },',
      '  { a, b = 1 }: { a: number; b?: number },',
      '  ...rest: number[]',
      '): number {',
      '  return a + b + rest.length',
      '}',
    ]),
  )
  expect(functionOf(file, 'withDefault')).toMatchObject({
    parameterCount: 2,
    cyclomaticComplexity: 1,
    returnPathCount: 1,
  })
  expect(functionOf(file, 'params')).toMatchObject({
    parameterCount: 2,
    cyclomaticComplexity: 1,
    returnPathCount: 1,
  })
})

it('derives fan-in, fan-out, transitive impact and layers from graph input', () => {
  const graph: readonly ComplexityGraphNode[] = [
    { path: 'a.ts', layer: 'entry', dependsOn: ['b.ts', 'c.ts'] },
    { path: 'b.ts', layer: 'domain', dependsOn: ['c.ts'] },
    { path: 'c.ts', layer: 'domain', dependsOn: [] },
    { path: 'd.ts', layer: 'domain', dependsOn: [] },
  ]
  expect(graphComplexity(graph)).toEqual({
    fanIn: { 'a.ts': 0, 'b.ts': 1, 'c.ts': 2, 'd.ts': 0 },
    fanOut: { 'a.ts': 2, 'b.ts': 1, 'c.ts': 0, 'd.ts': 0 },
    transitiveImpactedFiles: { 'a.ts': 0, 'b.ts': 1, 'c.ts': 2, 'd.ts': 0 },
    layerByPath: { 'a.ts': 'entry', 'b.ts': 'domain', 'c.ts': 'domain', 'd.ts': 'domain' },
  })
  const c = measureFileComplexity('c.ts', 'function c(): void {}', { graph })
  expect(c).toMatchObject({ fanIn: 2, fanOut: 0, transitiveImpactedFiles: 2, layer: 'domain' })
  const unknown = measureFileComplexity('z.ts', 'function z(): void {}', { graph })
  expect(unknown).toMatchObject({
    fanIn: null,
    fanOut: null,
    transitiveImpactedFiles: null,
    layer: null,
  })
  const files = measureFilesComplexity(
    [
      { path: 'a.ts', source: 'function a(): void {}' },
      { path: 'b.ts', source: 'function b(): void {}' },
      { path: 'c.ts', source: 'function c(): void {}' },
      { path: 'd.ts', source: 'function d(): void {}' },
    ],
    { graph },
  )
  expect(
    files.map((file) => [file.path, file.fanIn, file.fanOut, file.transitiveImpactedFiles]),
  ).toEqual([
    ['a.ts', 0, 2, 0],
    ['b.ts', 1, 1, 1],
    ['c.ts', 2, 0, 2],
    ['d.ts', 0, 0, 0],
  ])
  expect(applyGraphComplexity([measure('function x(): void {}', 'x.ts')], graph)[0]).toMatchObject({
    path: 'x.ts',
    fanIn: null,
    fanOut: null,
    transitiveImpactedFiles: null,
    layer: null,
  })
  const deduped = graphComplexity([
    { path: 'a.ts', dependsOn: ['b.ts', 'b.ts', 'a.ts'] },
    { path: 'b.ts', dependsOn: [] },
  ])
  expect(deduped.fanOut).toEqual({ 'a.ts': 1, 'b.ts': 0 })
  expect(deduped.fanIn).toEqual({ 'a.ts': 0, 'b.ts': 1 })
  const cycle = graphComplexity([
    { path: 'x.ts', dependsOn: ['y.ts'] },
    { path: 'y.ts', dependsOn: ['x.ts'] },
  ])
  expect(cycle.transitiveImpactedFiles).toEqual({ 'x.ts': 1, 'y.ts': 1 })
})

it('aggregates file, function and complexity distributions, concentration and layers', () => {
  const project = aggregateComplexity(aggregateFiles, { graph: aggregateGraph, topN: 2 })
  expect(project.fileCount).toBe(3)
  expect(project.functionCount).toBe(3)
  expect(project.sloc).toBe(12)
  expect(project.fileSize).toEqual({
    count: 3,
    sum: 12,
    min: 1,
    mean: 4,
    median: 5,
    p90: 6,
    p95: 6,
    max: 6,
  })
  expect(project.functionSize).toEqual(project.fileSize)
  expect(project.cyclomatic).toEqual({
    count: 3,
    sum: 8,
    min: 1,
    mean: 8 / 3,
    median: 3,
    p90: 4,
    p95: 4,
    max: 4,
  })
  expect(project.cognitive).toEqual({
    count: 3,
    sum: 5,
    min: 0,
    mean: 5 / 3,
    median: 2,
    p90: 3,
    p95: 3,
    max: 3,
  })
  expect(project.maxNestingDepth).toBe(1)
  expect(project.highComplexity).toEqual({ count: 0, ratio: 0, threshold: 10 })
  expect(project.highCognitive).toEqual({ count: 0, ratio: 0, threshold: 15 })
  expect(project.hugeFunctions).toEqual({ count: 0, ratio: 0, threshold: 60 })
  expect(project.concentration).toEqual({ gini: 0.25, topFileShare: 0.5, topDecileShare: 0.5 })
  expect(project.topContributors).toEqual([
    {
      path: 'src/domain.ts',
      cyclomatic: 4,
      cognitive: 3,
      sloc: 6,
      functionCount: 1,
      share: 0.5,
    },
    {
      path: 'src/app.ts',
      cyclomatic: 3,
      cognitive: 2,
      sloc: 5,
      functionCount: 1,
      share: 0.375,
    },
  ])
  expect(project.algorithm).toEqual(COMPLEXITY_ALGORITHM)
  expect(project.thresholds).toEqual(DEFAULT_COMPLEXITY_THRESHOLDS)
  expect(project.growth).toBeNull()
})

it('aggregates per-layer distributions from graph layers', () => {
  const project = aggregateComplexity(aggregateFiles, { graph: aggregateGraph })
  expect(project.layers.map((layer) => layer.layer)).toEqual(['domain', 'entry'])
  expect(project.layers[0]).toMatchObject({
    layer: 'domain',
    fileCount: 2,
    functionCount: 2,
    sloc: 7,
    maxNestingDepth: 1,
    highComplexity: { count: 0, ratio: 0, threshold: 10 },
    hugeFunctions: { count: 0, ratio: 0, threshold: 60 },
  })
  expect(project.layers[0]?.cyclomatic).toEqual({
    count: 2,
    sum: 5,
    min: 1,
    mean: 2.5,
    median: 2.5,
    p90: 4,
    p95: 4,
    max: 4,
  })
  expect(project.layers[0]?.cognitive).toEqual({
    count: 2,
    sum: 3,
    min: 0,
    mean: 1.5,
    median: 1.5,
    p90: 3,
    p95: 3,
    max: 3,
  })
  expect(project.layers[1]).toMatchObject({
    layer: 'entry',
    fileCount: 1,
    functionCount: 1,
    sloc: 5,
    maxNestingDepth: 1,
  })
  expect(project.layers[1]?.cyclomatic).toMatchObject({ count: 1, sum: 3, median: 3, max: 3 })
  expect(project.layers[1]?.cognitive).toMatchObject({ count: 1, sum: 2, median: 2, max: 2 })
  const unlayered = aggregateComplexity([measure('function x(): void {}', 'src/x.ts')])
  expect(unlayered.layers.map((layer) => layer.layer)).toEqual(['unassigned'])
})

it('aggregates an empty project without misleading ratios or concentration', () => {
  const project = aggregateComplexity([])
  expect(project).toMatchObject({
    fileCount: 0,
    functionCount: 0,
    sloc: 0,
    maxNestingDepth: 0,
    highComplexity: { count: 0, ratio: null, threshold: 10 },
    highCognitive: { count: 0, ratio: null, threshold: 15 },
    hugeFunctions: { count: 0, ratio: null, threshold: 60 },
    concentration: { gini: null, topFileShare: null, topDecileShare: null },
    topContributors: [],
    growth: null,
    layers: [],
    thresholds: DEFAULT_COMPLEXITY_THRESHOLDS,
    algorithm: COMPLEXITY_ALGORITHM,
  })
  expect(project.cyclomatic.count).toBe(0)
  expect(project.fileSize.median).toBeNull()
})

it('computes added, removed, net and new-code complexity through the growth hook', () => {
  const baselineKeep = sourceOf([
    'function keep(x: number): number {',
    '  if (x > 0) return 1',
    '  if (x < 0) return -1',
    '  return 0',
    '}',
  ])
  const baselineGone = sourceOf([
    'function gone(x: number): number {',
    '  if (x > 0) return 1',
    '  if (x < 0) return -1',
    '  if (x === 0) return 0',
    '  return 2',
    '}',
  ])
  const currentKeep = sourceOf([
    'function keep(x: number): number {',
    '  if (x > 0) return 1',
    '  if (x < 0) return -1',
    '  if (x === 0) return 0',
    '  if (x === 1) return 1',
    '  return 0',
    '}',
  ])
  const currentNew = sourceOf(['function fresh(x: number): number {', '  return x + 1', '}'])
  const baseline = [
    measureFileComplexity('src/keep.ts', baselineKeep),
    measureFileComplexity('src/gone.ts', baselineGone),
  ]
  const current = [
    measureFileComplexity('src/keep.ts', currentKeep),
    measureFileComplexity('src/new.ts', currentNew),
  ]
  const addedLines = {
    'src/keep.ts': [
      { start: 4, end: 5 },
      { start: 5, end: 5 },
    ],
    'src/new.ts': [{ start: 1, end: 3 }],
    'src/missing.ts': [{ start: 1, end: 1 }],
  }
  const growth = complexityGrowth({ baseline, current, addedLines })
  expect(growth).toMatchObject({
    baselineCyclomatic: 7,
    currentCyclomatic: 6,
    baselineCognitive: 5,
    currentCognitive: 4,
    added: 3,
    removed: 4,
    net: -1,
    addedCognitive: 2,
    removedCognitive: 3,
    netCognitive: -1,
    growthRate: -1 / 7,
    cognitiveGrowthRate: -1 / 5,
  })
  expect(
    growth.files.map(({ path, status, added, removed, net }) => [
      path,
      status,
      added,
      removed,
      net,
    ]),
  ).toEqual([
    ['src/gone.ts', 'removed', 0, 4, -4],
    ['src/keep.ts', 'changed', 2, 0, 2],
    ['src/new.ts', 'added', 1, 0, 1],
  ])
  expect(growth.newCode).toEqual({
    paths: ['src/keep.ts', 'src/new.ts'],
    addedLines: 5,
    functions: 2,
    sloc: 10,
    cyclomatic: 6,
    cognitive: 4,
    unmatchedPaths: ['src/missing.ts'],
  })
  expect(complexityGrowth({ baseline, current }).newCode).toBeNull()
  expect(complexityGrowth({ baseline: [], current }).growthRate).toBeNull()
  expect(complexityGrowth({ baseline: [], current }).cognitiveGrowthRate).toBeNull()
  expect(aggregateComplexity(current, { baseline, addedLines }).growth).toEqual(growth)
})

it('is deterministic across repeated calls and input ordering', () => {
  const sources = [
    { path: 'src/app.ts', source: appSource },
    { path: 'src/domain.ts', source: domainSource },
    { path: 'src/util.ts', source: utilSource },
  ]
  const files = measureFilesComplexity(sources, { graph: aggregateGraph })
  const again = measureFilesComplexity(sources, { graph: aggregateGraph })
  expect(JSON.stringify(again)).toBe(JSON.stringify(files))
  const forward = aggregateComplexity(files, { graph: aggregateGraph, topN: 3 })
  const reversed = aggregateComplexity([...files].reverse(), {
    graph: aggregateGraph,
    topN: 3,
  })
  expect(reversed).toEqual(forward)
  expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward))
  expect(measure('function a(): void {}')).toEqual(measure('function a(): void {}'))
})

it('documents algorithm identity and threshold sources', () => {
  expect(COMPLEXITY_ALGORITHM).toEqual({
    id: 'forgeloop-architecture-complexity',
    version: '1.0.0',
    cyclomatic: 'mccabe-cc-v1',
    cognitive: 'forgeloop-cognitive-v1',
    percentile: 'nearest-rank',
  })
  expect(DEFAULT_COMPLEXITY_THRESHOLDS).toEqual({
    highCyclomatic: 10,
    highCognitive: 15,
    hugeFunctionSloc: 60,
  })
  for (const source of Object.values(COMPLEXITY_THRESHOLD_SOURCES)) {
    expect(source.length).toBeGreaterThan(0)
  }
  expect(COMPLEXITY_THRESHOLD_SOURCES.hugeFunctionSloc.toLowerCase()).toContain('experimental')
  expect(COMPLEXITY_THRESHOLD_SOURCES.highCyclomatic).toContain('McCabe')
  expect(COMPLEXITY_THRESHOLD_SOURCES.highCognitive).toContain('SonarSource')
})
