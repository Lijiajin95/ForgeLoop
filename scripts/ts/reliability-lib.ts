/**
 * 进阶可靠性门禁的共享工具：读清单、跑 vitest、解析报告、记录错误。
 * 只用 Node 标准库；脚本本身不进入覆盖率统计（src 之外）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  booleanFieldOf,
  fieldOf,
  numberFieldOf,
  parseJsonRecord,
  recordOf,
  stringFieldOf,
} from './support/runtime.ts'

export const ROOT = resolve(import.meta.dirname, '../..')
export const PKG = join(ROOT, 'packages', 'forgeloop')
export const REPORTS = join(ROOT, 'reports')
export const CONTRACT_PATH = join(ROOT, 'contracts', 'reliability.json')
export const VITEST_BIN = join(
  dirname(fileURLToPath(import.meta.resolve('vitest/package.json'))),
  'vitest.mjs',
)

export interface PropertyTest {
  readonly file: string
  readonly title: string
  readonly min_runs: number
}

export interface Invariant {
  readonly id: string
  readonly title: string
  readonly statement: string
  readonly modules: readonly string[]
  readonly tests: readonly string[]
  readonly gates: readonly string[]
  readonly property_test?: PropertyTest
  readonly na_reason?: string
}

export interface Transition {
  readonly from: string
  readonly to: string
  readonly via: string
  readonly tested?: boolean
}

export interface StateMachine {
  readonly id: string
  readonly title: string
  readonly module: string
  readonly states: readonly string[]
  readonly initial: string
  readonly terminal: readonly string[]
  readonly frozen?: readonly string[]
  readonly transitions: readonly Transition[]
  readonly transition_rule?: 'explicit' | 'complete'
  readonly tests: readonly string[]
}

export interface Scenario {
  readonly id: string
  readonly title: string
  readonly risk: string
  readonly tests: readonly string[]
  readonly test_titles?: readonly string[]
  readonly gates: readonly string[]
  readonly na_reason?: string
}

export interface Contract {
  readonly schema_version: number
  readonly gates: Record<string, { readonly command: string; readonly description: string }>
  readonly modules: ReadonlyArray<{ readonly id: string; readonly path: string }>
  readonly invariants: readonly Invariant[]
  readonly state_machines: readonly StateMachine[]
  readonly scenarios: readonly Scenario[]
  readonly stability: {
    readonly rounds: number
    readonly seed: number
    readonly tests: ReadonlyArray<{ readonly file: string; readonly reason: string }>
  }
  readonly mutation: {
    readonly break: number
    readonly controlled_scope: readonly string[]
    readonly critical_files: readonly string[]
    readonly equivalent_mutants: ReadonlyArray<{
      readonly file: string
      readonly line: number
      readonly mutator: string
      readonly reason: string
      /** 被变异源码行的原文；给出时按内容匹配，避免行号漂移让豁免失效。 */
      readonly snippet?: string
    }>
  }
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function unknownArrayOf(value: unknown, what: string): readonly unknown[] {
  if (!isUnknownArray(value)) throw new Error(`${what}不是数组`)
  return value
}

function textArrayOf(value: unknown, what: string): readonly string[] {
  return unknownArrayOf(value, what).map((item: unknown) => {
    if (typeof item !== 'string') throw new Error(`${what}包含非字符串`)
    return item
  })
}

function optionalText(value: unknown, key: string): string | undefined {
  return key in recordOf(value) ? stringFieldOf(value, key) : undefined
}

function optionalBoolean(value: unknown, key: string): boolean | undefined {
  return key in recordOf(value) ? booleanFieldOf(value, key) : undefined
}

function optionalTextArray(value: unknown, key: string): readonly string[] | undefined {
  const record = recordOf(value)
  if (!(key in record)) return undefined
  return textArrayOf(record[key], `字段 ${key}`)
}

function optionalObject(value: unknown, key: string): Record<string, unknown> | undefined {
  const record = recordOf(value)
  if (!(key in record)) return undefined
  return recordOf(record[key], `字段 ${key}`)
}

function propertyTestOf(value: unknown): PropertyTest {
  return {
    file: stringFieldOf(value, 'file'),
    title: stringFieldOf(value, 'title'),
    min_runs: numberFieldOf(value, 'min_runs'),
  }
}

function invariantOf(value: unknown): Invariant {
  const propertyTest = optionalObject(value, 'property_test')
  const naReason = optionalText(value, 'na_reason')
  return {
    id: stringFieldOf(value, 'id'),
    title: stringFieldOf(value, 'title'),
    statement: stringFieldOf(value, 'statement'),
    modules: textArrayOf(fieldOf(value, 'modules'), 'invariant.modules'),
    tests: textArrayOf(fieldOf(value, 'tests'), 'invariant.tests'),
    gates: textArrayOf(fieldOf(value, 'gates'), 'invariant.gates'),
    ...(propertyTest === undefined ? {} : { property_test: propertyTestOf(propertyTest) }),
    ...(naReason === undefined ? {} : { na_reason: naReason }),
  }
}

function transitionOf(value: unknown): Transition {
  const tested = optionalBoolean(value, 'tested')
  return {
    from: stringFieldOf(value, 'from'),
    to: stringFieldOf(value, 'to'),
    via: stringFieldOf(value, 'via'),
    ...(tested === undefined ? {} : { tested }),
  }
}

function transitionRuleOf(value: unknown): 'explicit' | 'complete' | undefined {
  const rule = optionalText(value, 'transition_rule')
  if (rule === undefined) return undefined
  if (rule === 'explicit' || rule === 'complete') return rule
  throw new Error(`未知的 transition_rule：${rule}`)
}

function stateMachineOf(value: unknown): StateMachine {
  const frozen = optionalTextArray(value, 'frozen')
  const transitionRule = transitionRuleOf(value)
  return {
    id: stringFieldOf(value, 'id'),
    title: stringFieldOf(value, 'title'),
    module: stringFieldOf(value, 'module'),
    states: textArrayOf(fieldOf(value, 'states'), 'state_machine.states'),
    initial: stringFieldOf(value, 'initial'),
    terminal: textArrayOf(fieldOf(value, 'terminal'), 'state_machine.terminal'),
    ...(frozen === undefined ? {} : { frozen }),
    transitions: unknownArrayOf(fieldOf(value, 'transitions'), 'state_machine.transitions').map(
      transitionOf,
    ),
    ...(transitionRule === undefined ? {} : { transition_rule: transitionRule }),
    tests: textArrayOf(fieldOf(value, 'tests'), 'state_machine.tests'),
  }
}

function scenarioOf(value: unknown): Scenario {
  const testTitles = optionalTextArray(value, 'test_titles')
  const naReason = optionalText(value, 'na_reason')
  return {
    id: stringFieldOf(value, 'id'),
    title: stringFieldOf(value, 'title'),
    risk: stringFieldOf(value, 'risk'),
    tests: textArrayOf(fieldOf(value, 'tests'), 'scenario.tests'),
    ...(testTitles === undefined ? {} : { test_titles: testTitles }),
    gates: textArrayOf(fieldOf(value, 'gates'), 'scenario.gates'),
    ...(naReason === undefined ? {} : { na_reason: naReason }),
  }
}

function gatesOf(value: unknown): Contract['gates'] {
  const gates: Record<string, { readonly command: string; readonly description: string }> = {}
  for (const [id, gate] of Object.entries(recordOf(value, 'gates'))) {
    gates[id] = {
      command: stringFieldOf(gate, 'command'),
      description: stringFieldOf(gate, 'description'),
    }
  }
  return gates
}

function modulesOf(value: unknown): Contract['modules'] {
  return unknownArrayOf(value, 'modules').map((item) => ({
    id: stringFieldOf(item, 'id'),
    path: stringFieldOf(item, 'path'),
  }))
}

function stabilityOf(value: unknown): Contract['stability'] {
  return {
    rounds: numberFieldOf(value, 'rounds'),
    seed: numberFieldOf(value, 'seed'),
    tests: unknownArrayOf(fieldOf(value, 'tests'), 'stability.tests').map((item) => ({
      file: stringFieldOf(item, 'file'),
      reason: stringFieldOf(item, 'reason'),
    })),
  }
}

function mutationOf(value: unknown): Contract['mutation'] {
  return {
    break: numberFieldOf(value, 'break'),
    controlled_scope: textArrayOf(fieldOf(value, 'controlled_scope'), 'mutation.controlled_scope'),
    critical_files: textArrayOf(fieldOf(value, 'critical_files'), 'mutation.critical_files'),
    equivalent_mutants: unknownArrayOf(
      fieldOf(value, 'equivalent_mutants'),
      'mutation.equivalent_mutants',
    ).map((item) => {
      const snippet = optionalText(item, 'snippet')
      return {
        file: stringFieldOf(item, 'file'),
        line: numberFieldOf(item, 'line'),
        mutator: stringFieldOf(item, 'mutator'),
        reason: stringFieldOf(item, 'reason'),
        ...(snippet === undefined ? {} : { snippet }),
      }
    }),
  }
}

function contractOf(value: unknown): Contract {
  const record = recordOf(value, '可靠性契约')
  return {
    schema_version: numberFieldOf(record, 'schema_version'),
    gates: gatesOf(fieldOf(record, 'gates')),
    modules: modulesOf(fieldOf(record, 'modules')),
    invariants: unknownArrayOf(fieldOf(record, 'invariants'), 'invariants').map(invariantOf),
    state_machines: unknownArrayOf(fieldOf(record, 'state_machines'), 'state_machines').map(
      stateMachineOf,
    ),
    scenarios: unknownArrayOf(fieldOf(record, 'scenarios'), 'scenarios').map(scenarioOf),
    stability: stabilityOf(fieldOf(record, 'stability')),
    mutation: mutationOf(fieldOf(record, 'mutation')),
  }
}

export function loadContract(): Contract {
  return contractOf(parseJsonRecord(readFileSync(CONTRACT_PATH, 'utf8'), '可靠性契约'))
}

export function ensureReports(): void {
  mkdirSync(REPORTS, { recursive: true })
}

export interface RunResult {
  readonly ok: boolean
  readonly code: number | null
  readonly signal: string | null
  readonly stdout: string
  readonly stderr: string
  readonly durationMs: number
  readonly timedOut: boolean
}

export function run(
  command: string,
  args: readonly string[],
  options: {
    cwd?: string
    env?: Record<string, string | undefined>
    timeoutMs?: number
  } = {},
): RunResult {
  const started = Date.now()
  const result = spawnSync(command, [...args], {
    cwd: options.cwd ?? ROOT,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 900_000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: '1', FORCE_COLOR: '0', ...(options.env ?? {}) },
  })
  const spawnError = result.error ? `spawn error: ${result.error.message}` : ''
  return {
    ok: result.status === 0,
    code: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout,
    stderr: [result.stderr, spawnError].filter(Boolean).join('\n'),
    durationMs: Date.now() - started,
    timedOut: result.error?.name === 'Error' && /ETIMEDOUT|timed out/i.test(result.error.message),
  }
}

export type Status = 'PASS' | 'FAIL' | 'ERROR' | 'NOT_APPLICABLE'

export interface TestCounts {
  readonly files: number
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly skipped: number
}

export interface VitestOutcome {
  readonly status: Status
  readonly counts: TestCounts
  readonly files: readonly string[]
  readonly durationMs: number
  readonly command: string
  readonly detail: string
  readonly reportPath: string | null
}

function failureDetails(file: string, parsed: TestCounts, result: RunResult): string[] {
  const details = [`${file}: ${parsed.failed} 个失败 / ${parsed.total} 个用例`]
  if (result.stderr.trim()) details.push(tail(result.stderr))
  return details
}

/** 逐个文件串行运行，避免并行负载把重型用例挤成超时。 */
export function runVitestFiles(
  files: readonly string[],
  options: {
    group: string
    env?: Record<string, string | undefined>
    timeoutMsPerFile?: number
  },
): VitestOutcome {
  ensureReports()
  const reportPath = join(REPORTS, `reliability-${options.group}.json`)
  let filesRun = 0
  let total = 0
  let passed = 0
  let failed = 0
  let skipped = 0
  let durationMs = 0
  let status: Status = 'PASS'
  const details: string[] = []
  const executed: string[] = []
  for (const file of files) {
    const absolute = resolve(ROOT, file)
    if (!existsSync(absolute)) {
      status = 'ERROR'
      details.push(`测试文件不存在：${file}`)
      continue
    }
    const outFile = join(REPORTS, `vitest-${options.group}-${file.replaceAll('/', '_')}.json`)
    const result = run(
      process.execPath,
      [
        VITEST_BIN,
        'run',
        absolute,
        '--no-file-parallelism',
        '--reporter=json',
        `--outputFile=${outFile}`,
      ],
      {
        cwd: PKG,
        ...(options.env === undefined ? {} : { env: options.env }),
        timeoutMs: options.timeoutMsPerFile ?? 600_000,
      },
    )
    durationMs += result.durationMs
    filesRun += 1
    executed.push(file)
    const parsed = parseVitestJson(outFile)
    if (parsed) {
      total += parsed.total
      passed += parsed.passed
      failed += parsed.failed
      skipped += parsed.skipped
      if (parsed.failed > 0 || !result.ok) {
        status = 'FAIL'
        details.push(...failureDetails(file, parsed, result))
      }
    } else if (!result.ok) {
      // 没有可信 JSON：无法区分测试失败与运行环境问题，一律按 ERROR，不按 PASS。
      status = 'ERROR'
      details.push(`${file}: 未能生成测试报告（exit ${String(result.code)}）`)
      if (result.stderr.trim()) details.push(tail(result.stderr))
    } else {
      details.push(`${file}: 报告缺失，但进程成功（按 ERROR 处理）`)
      status = status === 'FAIL' ? 'FAIL' : 'ERROR'
    }
  }
  if (filesRun === 0 && status === 'PASS') status = 'NOT_APPLICABLE'
  const outcome: VitestOutcome = {
    status,
    counts: { files: filesRun, total, passed, failed, skipped },
    files: executed,
    durationMs,
    command: 'vitest run <registered files> --no-file-parallelism --reporter=json',
    detail: details.join('\n'),
    reportPath,
  }
  writeJson(reportPath, outcome)
  return outcome
}

export function parseVitestReport(path: string): TestCounts | null {
  return parseVitestJson(path)
}

function parseVitestJson(path: string): TestCounts | null {
  if (!existsSync(path)) return null
  try {
    const raw = parseJsonRecord(readFileSync(path, 'utf8'), 'vitest 报告')
    const results = raw['testResults']
    const num = (value: unknown): number => (typeof value === 'number' ? value : 0)
    return {
      files: Array.isArray(results) ? results.length : 0,
      total: num(raw['numTotalTests']),
      passed: num(raw['numPassedTests']),
      failed: num(raw['numFailedTests']),
      skipped: num(raw['numPendingTests']),
    }
  } catch {
    return null
  }
}

export function tail(text: string, lines = 12): string {
  return text.trim().split('\n').slice(-lines).join('\n')
}

export function registeredByGroup(contract: Contract, group: string): string[] {
  const files = new Set<string>()
  if (group === 'properties') {
    for (const invariant of contract.invariants) {
      if (invariant.property_test) files.add(invariant.property_test.file)
      for (const file of invariant.tests) files.add(file)
    }
  } else if (group === 'state-machine') {
    for (const machine of contract.state_machines) {
      for (const file of machine.tests) files.add(file)
    }
  } else if (group === 'scenarios') {
    for (const scenario of contract.scenarios) {
      for (const file of scenario.tests) files.add(file)
    }
  } else if (group === 'stability') {
    for (const test of contract.stability.tests) files.add(test.file)
  }
  return [...files].sort()
}

export function writeJson(path: string, value: unknown): void {
  ensureReports()
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}
