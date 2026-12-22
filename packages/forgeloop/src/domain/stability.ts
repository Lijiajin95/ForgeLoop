export interface ReliabilityStability {
  readonly generatedAt: string
  readonly rounds: number
  readonly seed: string
  readonly status: string
  readonly files: number
  readonly attempts: number
  readonly passed: number
  readonly failed: number
  readonly errors: number
  readonly flakyFiles: number
  readonly consistentFiles: number
  readonly flakyRate: number | null
  readonly repeatConsistency: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rateOf(pass: number, total: number): number | null {
  return total === 0 ? null : Math.round((pass / total) * 1000) / 10
}

function seedText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

interface TestStabilitySummary {
  readonly attempts: number
  readonly passed: number
  readonly failed: number
  readonly errors: number
  readonly flaky: boolean
  readonly consistent: boolean
}

function summarizeStabilityTest(item: unknown): TestStabilitySummary {
  if (!isRecord(item)) {
    return { attempts: 0, passed: 0, failed: 0, errors: 0, flaky: false, consistent: false }
  }
  const rows = Array.isArray(item['attempts']) ? item['attempts'] : []
  let attempts = 0
  let passed = 0
  let failed = 0
  let errors = 0
  let hadPass = false
  let hadFail = false
  let allPass = rows.length > 0
  for (const raw of rows) {
    if (!isRecord(raw)) {
      allPass = false
      continue
    }
    attempts += 1
    if (raw['status'] === 'pass') {
      passed += 1
      hadPass = true
    } else if (raw['status'] === 'fail') {
      failed += 1
      hadFail = true
      allPass = false
    } else {
      errors += 1
      allPass = false
    }
  }
  return { attempts, passed, failed, errors, flaky: hadPass && hadFail, consistent: allPass }
}

/** 把 stability.json 的逐文件多轮结果折算成快照里的稳定性摘要；损坏或缺失返回 null。 */
export function summarizeStability(value: unknown): ReliabilityStability | null {
  if (!isRecord(value)) return null
  const tests = Array.isArray(value['tests']) ? value['tests'] : []
  let attempts = 0
  let passed = 0
  let failed = 0
  let errors = 0
  let flakyFiles = 0
  let consistentFiles = 0
  for (const item of tests) {
    const summary = summarizeStabilityTest(item)
    attempts += summary.attempts
    passed += summary.passed
    failed += summary.failed
    errors += summary.errors
    if (summary.flaky) flakyFiles += 1
    if (summary.consistent) consistentFiles += 1
  }
  const files = tests.length
  const rounds = value['rounds']
  return {
    generatedAt: typeof value['generatedAt'] === 'string' ? value['generatedAt'] : '',
    rounds: typeof rounds === 'number' && Number.isFinite(rounds) ? rounds : 0,
    seed: seedText(value['seed']),
    status: typeof value['status'] === 'string' ? value['status'] : '',
    files,
    attempts,
    passed,
    failed,
    errors,
    flakyFiles,
    consistentFiles,
    flakyRate: rateOf(flakyFiles, files),
    repeatConsistency: rateOf(consistentFiles, files),
  }
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function rate(value: unknown): number | null | undefined {
  if (value === null) return null
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 读取已汇总的快照 stability 字段；不属于该结构时返回 null。 */
export function parseStabilitySummary(value: unknown): ReliabilityStability | null {
  if (!isRecord(value)) return null
  const files = count(value['files'])
  const attempts = count(value['attempts'])
  const passed = count(value['passed'])
  const failed = count(value['failed'])
  const errors = count(value['errors'])
  const flakyFiles = count(value['flakyFiles'])
  const consistentFiles = count(value['consistentFiles'])
  const flakyRate = rate(value['flakyRate'])
  const repeatConsistency = rate(value['repeatConsistency'])
  if (
    files === null ||
    attempts === null ||
    passed === null ||
    failed === null ||
    errors === null ||
    flakyFiles === null ||
    consistentFiles === null ||
    flakyRate === undefined ||
    repeatConsistency === undefined
  ) {
    return null
  }
  return {
    generatedAt: typeof value['generatedAt'] === 'string' ? value['generatedAt'] : '',
    rounds: count(value['rounds']) ?? 0,
    seed: seedText(value['seed']),
    status: typeof value['status'] === 'string' ? value['status'] : '',
    files,
    attempts,
    passed,
    failed,
    errors,
    flakyFiles,
    consistentFiles,
    flakyRate,
    repeatConsistency,
  }
}
