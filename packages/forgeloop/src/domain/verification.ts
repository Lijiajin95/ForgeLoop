import { builtinModules } from 'node:module'
import { createHash } from 'node:crypto'
import { asRecord as recordOf } from './json.js'
import { MalformedError } from './errors.js'
import { parseJsonLoose } from './requirement.js'

export interface VerificationScenarioPlan {
  readonly scenario: string
  readonly acceptanceCriterion: string
  readonly method: string
  readonly required: boolean
  readonly pointIds?: readonly string[]
  readonly acceptanceIds?: readonly string[]
}

export interface PlanReview {
  readonly verdict: 'pass' | 'block'
  readonly blocking: readonly string[]
  readonly findings: readonly string[]
  readonly summary: string
  readonly verificationPlan: readonly VerificationScenarioPlan[]
}

export interface VerificationCommand {
  readonly label: string
  readonly argv: readonly string[]
}

export type VerificationScenarioStatus = 'pass' | 'fail' | 'not_verified'

export interface VerificationScenarioResult {
  readonly scenario: string
  readonly status: VerificationScenarioStatus
  readonly evidence: string
  readonly commands: readonly string[]
}

export interface VerificationReport {
  readonly verdict: 'pass' | 'block'
  readonly summary: string
  readonly findings: readonly string[]
  readonly blocking: readonly string[]
  readonly scenarios: readonly VerificationScenarioResult[]
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new MalformedError(`${what}必须是 JSON 对象`)
  }
  return recordOf(value) ?? {}
}

function nonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new MalformedError(`${field} 必须是非空字符串`)
  }
  return value.trim()
}

function stringList(value: unknown, field: string, allowEmpty: boolean): string[] {
  if (value === undefined && allowEmpty) return []
  if (!Array.isArray(value)) throw new MalformedError(`${field} 必须是字符串数组`)
  const items = value.map((item) => nonEmpty(item, field))
  if (!allowEmpty && items.length === 0) throw new MalformedError(`${field} 不能为空`)
  return items
}

function optionalStringList(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  return stringList(value, field, true)
}

function refsField(
  data: Record<string, unknown>,
  field: string,
): { pointIds?: string[]; acceptanceIds?: string[] } {
  const pointIds = optionalStringList(data['point_ids'] ?? data['pointIds'], `${field}.point_ids`)
  const acceptanceIds = optionalStringList(
    data['acceptance_ids'] ?? data['acceptanceIds'],
    `${field}.acceptance_ids`,
  )
  return {
    ...(pointIds.length > 0 ? { pointIds } : {}),
    ...(acceptanceIds.length > 0 ? { acceptanceIds } : {}),
  }
}

function verdictOf(value: unknown, what: string): 'pass' | 'block' {
  if (value !== 'pass' && value !== 'block') {
    throw new MalformedError(`${what}结论必须是 pass 或 block，实际 ${JSON.stringify(value)}`)
  }
  return value
}

function parseVerificationPlan(value: unknown, required: boolean): VerificationScenarioPlan[] {
  if (value === undefined) {
    if (required) throw new MalformedError('实现前评审通过时必须给出验证计划')
    return []
  }
  if (!Array.isArray(value)) throw new MalformedError('verification_plan 必须是数组')
  const plan = value.map((item, index) => {
    const data = asRecord(item, `verification_plan[${index}]`)
    const requiredFlag = data['required']
    if (typeof requiredFlag !== 'boolean') {
      throw new MalformedError(`verification_plan[${index}].required 必须是布尔值`)
    }
    return {
      scenario: nonEmpty(data['scenario'], `verification_plan[${index}].scenario`),
      acceptanceCriterion: nonEmpty(
        data['acceptance_criterion'] ?? data['acceptanceCriterion'],
        `verification_plan[${index}].acceptance_criterion`,
      ),
      method: nonEmpty(data['method'], `verification_plan[${index}].method`),
      required: requiredFlag,
      ...refsField(data, `verification_plan[${index}]`),
    }
  })
  if (required && plan.length === 0) {
    throw new MalformedError('实现前评审通过时验证计划不能为空')
  }
  if (required && !plan.some((item) => item.required)) {
    throw new MalformedError('验证计划至少要有一种必过场景')
  }
  if (new Set(plan.map((item) => item.scenario)).size !== plan.length) {
    throw new MalformedError('验证计划的场景不能重复')
  }
  return plan
}

export function parsePlanReview(raw: string): PlanReview {
  const data = asRecord(parseJsonLoose(raw, '实现前评审结果'), '实现前评审结果')
  const verdict = verdictOf(data['verdict'], '实现前评审')
  const blocking = stringList(data['blocking'], 'blocking', true)
  const findings = stringList(data['findings'], 'findings', true)
  if (verdict === 'pass' && blocking.length > 0) {
    throw new MalformedError('实现前评审结论为 pass 时 blocking 必须为空')
  }
  if (verdict === 'block' && blocking.length === 0) {
    throw new MalformedError('实现前评审结论为 block 时必须给出至少一条阻断原因')
  }
  return {
    verdict,
    blocking,
    findings,
    summary: nonEmpty(data['summary'], 'summary'),
    verificationPlan: parseVerificationPlan(data['verification_plan'], verdict === 'pass'),
  }
}

export function parseVerificationCommands(raw: string): VerificationCommand[] {
  const parsed = parseJsonLoose(raw, '测试命令清单')
  const data = Array.isArray(parsed) ? { commands: parsed } : asRecord(parsed, '测试命令清单')
  if (!Array.isArray(data['commands']) || data['commands'].length === 0) {
    throw new MalformedError('测试命令清单必须给出至少一条命令')
  }
  if (data['commands'].length > MAX_VERIFICATION_COMMANDS)
    throw new MalformedError(`测试命令一次最多 ${MAX_VERIFICATION_COMMANDS} 条`)
  const commands = data['commands'].map((item, index) => {
    const command = asRecord(item, `commands[${index}]`)
    const argv = stringList(command['argv'], `commands[${index}].argv`, false)
    return {
      label: nonEmpty(command['label'], `commands[${index}].label`),
      argv,
    }
  })
  if (new Set(commands.map((command) => command.label)).size !== commands.length) {
    throw new MalformedError('测试命令的 label 不能重复')
  }
  return commands
}

export function parseVerificationReport(raw: string): VerificationReport {
  const data = asRecord(parseJsonLoose(raw, '独立测试报告'), '独立测试报告')
  const verdict = verdictOf(data['verdict'], '独立测试')
  const blocking = stringList(data['blocking'], 'blocking', true)
  const findings = stringList(data['findings'], 'findings', true)
  if (verdict === 'pass' && blocking.length > 0) {
    throw new MalformedError('独立测试结论为 pass 时 blocking 必须为空')
  }
  if (verdict === 'block' && blocking.length === 0) {
    throw new MalformedError('独立测试结论为 block 时必须给出至少一条阻断原因')
  }
  if (!Array.isArray(data['scenarios']))
    throw new MalformedError('独立测试报告必须给出 scenarios 数组')
  const scenarios = data['scenarios'].map((item, index) => {
    const scenario = asRecord(item, `scenarios[${index}]`)
    const status = scenario['status']
    if (status !== 'pass' && status !== 'fail' && status !== 'not_verified') {
      throw new MalformedError(`scenarios[${index}].status 必须是 pass、fail 或 not_verified`)
    }
    return {
      scenario: nonEmpty(scenario['scenario'], `scenarios[${index}].scenario`),
      status,
      evidence: typeof scenario['evidence'] === 'string' ? scenario['evidence'].trim() : '',
      commands: stringList(scenario['commands'], `scenarios[${index}].commands`, true),
    } satisfies VerificationScenarioResult
  })
  if (new Set(scenarios.map((scenario) => scenario.scenario)).size !== scenarios.length) {
    throw new MalformedError('独立测试报告的场景不能重复')
  }
  return {
    verdict,
    summary: nonEmpty(data['summary'], 'summary'),
    findings,
    blocking,
    scenarios,
  }
}

function referencesText(field: string, source: string): boolean {
  // 原文可能被换行或缩进重排：按“去掉全部空白”比较，标点与字词仍须逐字一致。
  const strip = (text: string): string => text.replace(/\s+/g, '')
  return strip(field).includes(strip(source))
}

export function validatePlanCoverage(
  analysis: {
    readonly scenarios: readonly string[]
    readonly acceptanceCriteria: readonly string[]
  },
  review: PlanReview,
): string[] {
  const issues: string[] = []
  for (const scenario of analysis.scenarios) {
    if (!review.verificationPlan.some((item) => referencesText(item.scenario, scenario))) {
      issues.push(`验证计划缺少业务场景：${scenario}`)
    }
  }
  for (const criterion of analysis.acceptanceCriteria) {
    if (
      !review.verificationPlan.some((item) => referencesText(item.acceptanceCriterion, criterion))
    ) {
      issues.push(`验证计划缺少验收标准：${criterion}`)
    }
  }
  return issues
}

export function validateVerificationCoverage(
  plan: readonly VerificationScenarioPlan[],
  report: VerificationReport,
): string[] {
  const issues: string[] = []
  for (const item of plan.filter((scenario) => scenario.required)) {
    const result = report.scenarios.find((scenario) => scenario.scenario === item.scenario)
    if (!result) {
      issues.push(`缺少必过场景的验证结果：${item.scenario}`)
      continue
    }
    if (result.status !== 'pass') {
      issues.push(`必过场景未通过：${item.scenario}（${result.status}）`)
      continue
    }
    if (!result.evidence) issues.push(`必过场景缺少证据：${item.scenario}`)
  }
  return issues
}

export interface VerificationCommandRun {
  readonly label: string
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly output: string
}

const MIN_EVIDENCE_CHARS = 8

function normalizeEvidence(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function matchesCommandOutput(output: string, evidence: string): boolean {
  const needle = normalizeEvidence(evidence)
  return needle.length >= MIN_EVIDENCE_CHARS && normalizeEvidence(output).includes(needle)
}

export function validateScenarioEvidence(
  plan: readonly VerificationScenarioPlan[],
  report: VerificationReport,
  runs: readonly VerificationCommandRun[],
): string[] {
  const issues: string[] = []
  const byLabel = new Map(runs.map((run) => [run.label, run]))
  for (const result of report.scenarios) {
    if (result.status !== 'pass') continue
    for (const label of result.commands) {
      if (!byLabel.has(label))
        issues.push(`场景 ${result.scenario} 引用了未执行的测试命令：${label}`)
    }
  }
  for (const item of plan.filter((scenario) => scenario.required)) {
    const result = report.scenarios.find((scenario) => scenario.scenario === item.scenario)
    if (!result || result.status !== 'pass') continue
    if (result.commands.length === 0) {
      issues.push(`必过场景没有关联测试命令：${item.scenario}`)
      continue
    }
    const referenced = result.commands
      .map((label) => byLabel.get(label))
      .filter((run): run is VerificationCommandRun => run !== undefined)
    if (referenced.length === 0) continue
    const executed = referenced.filter((run) => !run.timedOut && !run.aborted && run.exitCode === 0)
    if (executed.length === 0) {
      issues.push(`必过场景关联的测试命令没有成功执行：${item.scenario}`)
      continue
    }
    if (!executed.some((run) => matchesCommandOutput(run.output, result.evidence))) {
      issues.push(`必过场景证据无法在测试命令输出中核对：${item.scenario}`)
    }
  }
  return issues
}

export type VerificationCheckCategory = 'acceptance' | 'regression' | 'integration' | 'artifact'

const CHECK_CATEGORIES: readonly VerificationCheckCategory[] = [
  'acceptance',
  'regression',
  'integration',
  'artifact',
]

export interface VerificationCheckPlan {
  readonly label: string
  readonly argv: readonly string[]
  readonly expectedOutput: string
  readonly expectFailure: boolean
  readonly category?: VerificationCheckCategory
}

export interface VerificationPlanScenario extends VerificationScenarioPlan {
  readonly checks?: readonly VerificationCheckPlan[]
}

export interface VerificationFailureClosure {
  readonly argv: readonly string[]
  readonly reason: string
  readonly replacementLabel?: string
}

export interface VerificationPlan {
  readonly scenarios: readonly VerificationPlanScenario[]
  readonly changeReason?: string
  readonly failureClosures?: readonly VerificationFailureClosure[]
}

export interface VerificationFailureAttempt {
  readonly candidateSha256: string
  readonly attemptNumber: number
  readonly failureKind: string
  readonly reportJson: string
  readonly verifiedAt: string
  readonly blocking?: readonly string[]
}

export interface VerificationFailureItem {
  readonly signature: string
  readonly argv: readonly string[]
  readonly label: string
  readonly candidateSha256: string
  readonly attemptNumber: number
  readonly failureKind: string
  readonly reason: string
  readonly firstSeenAt: string
  readonly lastSeenAt: string
}

export function verificationFailureSignature(argv: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(argv)).digest('hex')
}

interface VerificationReportCommand {
  readonly label: string
  readonly argv: readonly string[]
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
}

function expectFailureByLabel(report: Record<string, unknown>): Map<string, boolean> {
  const expectFailure = new Map<string, boolean>()
  const plan = asRecord(report['verificationPlan'], '验证报告.verificationPlan')
  const scenarios = Array.isArray(plan['scenarios']) ? plan['scenarios'] : []
  for (const raw of scenarios) {
    const scenario = asRecord(raw, '验证报告场景')
    const checks = Array.isArray(scenario['checks']) ? scenario['checks'] : []
    for (const rawCheck of checks) {
      const check = asRecord(rawCheck, '验证报告检查')
      const label = check['label']
      if (typeof label !== 'string') continue
      expectFailure.set(label, check['expectFailure'] === true || check['expect_failure'] === true)
    }
  }
  return expectFailure
}

function reportCommands(report: Record<string, unknown>): VerificationReportCommand[] {
  const commands = Array.isArray(report['commands']) ? report['commands'] : []
  const parsed: VerificationReportCommand[] = []
  for (const raw of commands) {
    const command = asRecord(raw, '验证命令')
    const label = typeof command['label'] === 'string' ? command['label'] : ''
    const argv = Array.isArray(command['argv'])
      ? command['argv'].filter((item): item is string => typeof item === 'string')
      : []
    if (label === '' || argv.length === 0) continue
    parsed.push({
      label,
      argv,
      exitCode: typeof command['exitCode'] === 'number' ? command['exitCode'] : null,
      timedOut: command['timedOut'] === true,
      aborted: command['aborted'] === true,
    })
  }
  return parsed
}

export function openVerificationFailures(
  attempts: readonly VerificationFailureAttempt[],
): VerificationFailureItem[] {
  const open = new Map<string, VerificationFailureItem>()
  for (const attempt of attempts) {
    let report: Record<string, unknown>
    let expectFailure: Map<string, boolean>
    try {
      report = asRecord(parseJsonLoose(attempt.reportJson, '验证报告'), '验证报告')
      expectFailure = expectFailureByLabel(report)
    } catch {
      continue
    }
    const reason = (attempt.blocking ?? []).join('；').slice(0, 200)
    for (const command of reportCommands(report)) {
      if (expectFailure.get(command.label) === true || command.aborted) continue
      const signature = verificationFailureSignature(command.argv)
      if (command.exitCode === 0 && !command.timedOut) {
        open.delete(signature)
        continue
      }
      const existing = open.get(signature)
      open.set(signature, {
        signature,
        argv: command.argv,
        label: command.label,
        candidateSha256: attempt.candidateSha256,
        attemptNumber: attempt.attemptNumber,
        failureKind: attempt.failureKind,
        reason,
        firstSeenAt: existing?.firstSeenAt ?? attempt.verifiedAt,
        lastSeenAt: attempt.verifiedAt,
      })
    }
  }
  return [...open.values()]
}

export function unclosedVerificationFailures(input: {
  attempts: readonly VerificationFailureAttempt[]
  plan: VerificationPlan
  commands: readonly VerificationReportCommand[]
}): VerificationFailureItem[] {
  const open = openVerificationFailures(input.attempts)
  if (open.length === 0) return []
  const expectFailure = new Map(
    input.plan.scenarios.flatMap((scenario) =>
      (scenario.checks ?? []).map((check): [string, boolean] => [check.label, check.expectFailure]),
    ),
  )
  const passedSignatures = new Set<string>()
  const passedLabels = new Set<string>()
  for (const command of input.commands) {
    if (command.exitCode !== 0 || command.timedOut || command.aborted) continue
    if (expectFailure.get(command.label) === true) continue
    passedSignatures.add(verificationFailureSignature(command.argv))
    passedLabels.add(command.label)
  }
  const closures = input.plan.failureClosures ?? []
  return open.filter((item) => {
    if (passedSignatures.has(item.signature)) return false
    const closure = closures.find(
      (candidate) => verificationFailureSignature(candidate.argv) === item.signature,
    )
    if (closure === undefined || closure.reason.trim() === '') return true
    const replacement = closure.replacementLabel ?? ''
    return replacement !== '' && !passedLabels.has(replacement)
  })
}

function parseFailureClosures(raw: unknown): VerificationFailureClosure[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new MalformedError('测试方案 failure_closures 必须是数组')
  const closures: VerificationFailureClosure[] = []
  for (const [index, item] of raw.entries()) {
    const closure = asRecord(item, `failure_closures[${index}]`)
    const argv = stringList(closure['argv'], `failure_closures[${index}].argv`, false)
    const reason = nonEmpty(closure['reason'], `failure_closures[${index}].reason`)
    const replacement = closure['replacement_label'] ?? closure['replacementLabel']
    if (replacement !== undefined && typeof replacement !== 'string') {
      throw new MalformedError(`failure_closures[${index}].replacement_label 必须是字符串`)
    }
    const replacementLabel = typeof replacement === 'string' ? replacement.trim() : ''
    closures.push({ argv, reason, ...(replacementLabel === '' ? {} : { replacementLabel }) })
  }
  return closures
}

export function unclosedFailureMessage(items: readonly VerificationFailureItem[]): string {
  const list = items
    .map((item) => `${item.label}（${item.argv.join(' ').slice(0, 120)}）`)
    .join('、')
  return `历史失败项未闭环：${list}；请重新执行原检查（相同 argv）并在本次通过，或在测试方案 failure_closures 中声明等价替代（replacement_label 必须本轮通过）`
}

export function parseRequirementVerificationPlan(raw: string): VerificationPlan {
  const data = asRecord(parseJsonLoose(raw, '测试方案'), '测试方案')
  if (!Array.isArray(data['scenarios']) || data['scenarios'].length === 0) {
    throw new MalformedError('测试方案必须给出至少一个业务场景')
  }
  if (data['scenarios'].length > 20) throw new MalformedError('测试方案的场景一次最多 20 个')
  const labels = new Set<string>()
  let totalChecks = 0
  const scenarios = data['scenarios'].map((item, index) => {
    const scenario = asRecord(item, `scenarios[${index}]`)
    if (typeof scenario['required'] !== 'boolean') {
      throw new MalformedError(`scenarios[${index}].required 必须是布尔值`)
    }
    if (scenario['checks'] !== undefined && !Array.isArray(scenario['checks'])) {
      throw new MalformedError(`scenarios[${index}].checks 必须是数组`)
    }
    const checks = (scenario['checks'] ?? []).map((rawCheck, checkIndex) => {
      const check = asRecord(rawCheck, `scenarios[${index}].checks[${checkIndex}]`)
      const label = nonEmpty(check['label'], `scenarios[${index}].checks[${checkIndex}].label`)
      if (labels.has(label)) throw new MalformedError(`测试方案的命令 label 不能重复：${label}`)
      labels.add(label)
      totalChecks += 1
      const expected = check['expected_output'] ?? check['expectedOutput']
      if (expected !== undefined && typeof expected !== 'string') {
        throw new MalformedError(
          `scenarios[${index}].checks[${checkIndex}].expected_output 必须是字符串`,
        )
      }
      const rawCategory = check['category']
      const category =
        rawCategory === undefined
          ? 'acceptance'
          : CHECK_CATEGORIES.find((item) => item === rawCategory)
      if (!category) {
        throw new MalformedError(
          `scenarios[${index}].checks[${checkIndex}].category 必须是 acceptance、regression、integration 或 artifact`,
        )
      }
      const expectFailure = check['expect_failure'] ?? check['expectFailure']
      if (expectFailure !== undefined && typeof expectFailure !== 'boolean') {
        throw new MalformedError(
          `scenarios[${index}].checks[${checkIndex}].expect_failure 必须是布尔值`,
        )
      }
      return {
        label,
        argv: stringList(check['argv'], `scenarios[${index}].checks[${checkIndex}].argv`, false),
        expectedOutput: typeof expected === 'string' ? expected.trim() : '',
        expectFailure: expectFailure === true,
        category,
      } satisfies VerificationCheckPlan
    })
    return {
      scenario: nonEmpty(scenario['scenario'], `scenarios[${index}].scenario`),
      acceptanceCriterion: nonEmpty(
        scenario['acceptance_criterion'] ?? scenario['acceptanceCriterion'],
        `scenarios[${index}].acceptance_criterion`,
      ),
      method: nonEmpty(scenario['method'], `scenarios[${index}].method`),
      required: scenario['required'],
      ...refsField(scenario, `scenarios[${index}]`),
      checks,
    } satisfies VerificationPlanScenario
  })
  if (totalChecks > MAX_VERIFICATION_COMMANDS)
    throw new MalformedError(`测试方案的命令一次最多 ${MAX_VERIFICATION_COMMANDS} 条`)
  if (new Set(scenarios.map((scenario) => scenario.scenario)).size !== scenarios.length) {
    throw new MalformedError('测试方案的场景不能重复')
  }
  if (!scenarios.some((scenario) => scenario.required)) {
    throw new MalformedError('测试方案至少要有一个必过场景')
  }
  const rawReason = data['change_reason'] ?? data['changeReason']
  if (rawReason !== undefined && typeof rawReason !== 'string') {
    throw new MalformedError('测试方案 change_reason 必须是字符串')
  }
  const changeReason = typeof rawReason === 'string' ? rawReason.trim() : ''
  const failureClosures = parseFailureClosures(data['failure_closures'] ?? data['failureClosures'])
  return {
    scenarios,
    ...(changeReason === '' ? {} : { changeReason }),
    ...(failureClosures.length === 0 ? {} : { failureClosures }),
  }
}

function planReferences(plan: VerificationPlan, source: string): boolean {
  return plan.scenarios.some((item) =>
    referencesText(`${item.scenario}\n${item.acceptanceCriterion}\n${item.method}`, source),
  )
}

export function validateExceptionMarkers(
  exceptions: readonly string[],
  plan: VerificationPlan,
): string[] {
  const issues: string[] = []
  const scripted = plan.scenarios.some((scenario) =>
    (scenario.checks ?? []).some((check) =>
      check.argv.some((arg) => arg.startsWith('verification/')),
    ),
  )
  if (scripted) return []
  const outputs = plan.scenarios.flatMap((scenario) =>
    (scenario.checks ?? []).map((check) => check.expectedOutput),
  )
  for (const item of exceptions) {
    for (const marker of exceptionMarkers(item)) {
      if (outputs.some((output) => output !== '' && output.includes(marker))) continue
      issues.push(
        `测试方案缺少异常标记断言：${item}（需要一条命令的 expected_output 包含 ${marker}）`,
      )
    }
  }
  // 也会让“缺失/失败”分支变成与环境耦合的猜测。
  const markers = new Set(exceptions.flatMap((item) => exceptionMarkers(item)))
  for (const scenario of plan.scenarios) {
    for (const check of scenario.checks ?? []) {
      if (check.expectedOutput === '') continue
      if (![...markers].some((marker) => check.expectedOutput.includes(marker))) continue
      if (TEMPDIR_TOKENS.test(check.argv.join(' '))) continue
      if (check.argv.some((arg) => arg.startsWith('verification/'))) continue
      issues.push(`测试方案的异常断言命令必须自建临时输入（不要依赖候选仓库状态）：${check.label}`)
    }
  }
  return issues
}

const TEMPDIR_TOKENS = /mkdtemp|mkdtempSync|mktemp|tempfile|TemporaryDirectory|tmpdir\s*\(/i

function exceptionMarkers(text: string): string[] {
  const markers = new Set<string>()
  for (const match of text.matchAll(/`([A-Za-z][A-Za-z0-9_-]{2,})`/g)) {
    if (match[1] !== undefined) markers.add(match[1])
  }
  for (const match of text.matchAll(
    /(?:输出|打印|提示|包含)(?:为|是|：|:)?\s*[`'"]?([A-Za-z][A-Za-z0-9_-]{2,})/g,
  )) {
    if (match[1] !== undefined) markers.add(match[1])
  }
  return [...markers]
}

function validateStructuredPlanRefs(
  plan: VerificationPlan,
  points: readonly { readonly id: string }[],
  items: readonly { readonly id: string }[],
): string[] {
  const issues: string[] = []
  const knownPoints = new Set(points.map((point) => point.id))
  const knownItems = new Set(items.map((item) => item.id))
  for (const scenario of plan.scenarios) {
    for (const pointId of scenario.pointIds ?? []) {
      if (!knownPoints.has(pointId)) issues.push(`测试方案引用了不存在的业务要点：${pointId}`)
    }
    for (const acceptanceId of scenario.acceptanceIds ?? []) {
      if (!knownItems.has(acceptanceId)) {
        issues.push(`测试方案引用了不存在的验收项：${acceptanceId}`)
      }
    }
  }
  return issues
}

function validateStructuredPlanCoverage(
  plan: VerificationPlan,
  points: readonly { readonly id: string }[],
  items: readonly { readonly id: string }[],
): string[] {
  const issues: string[] = []
  for (const point of points) {
    if (
      !plan.scenarios.some(
        (scenario) => scenario.required && (scenario.pointIds ?? []).includes(point.id),
      )
    ) {
      issues.push(`测试方案缺少必过场景覆盖业务要点：${point.id}`)
    }
  }
  for (const item of items) {
    if (
      !plan.scenarios.some(
        (scenario) => scenario.required && (scenario.acceptanceIds ?? []).includes(item.id),
      )
    ) {
      issues.push(`测试方案缺少必过场景覆盖验收项：${item.id}`)
    }
  }
  return issues
}

function acceptanceCategoryIssues(plan: VerificationPlan): string[] {
  const required = plan.scenarios.filter((scenario) => scenario.required)
  if (!required.some((scenario) => (scenario.checks ?? []).length > 0)) return []
  const structured = required.some((scenario) => (scenario.acceptanceIds ?? []).length > 0)
  if (!structured) {
    const checks = required.flatMap((scenario) => scenario.checks ?? [])
    return checks.some(
      (check) => (check.category ?? 'acceptance') === 'acceptance' && !check.expectFailure,
    )
      ? []
      : ['测试方案缺少本次验收（acceptance）检查']
  }
  return required
    .filter((scenario) => (scenario.acceptanceIds ?? []).length > 0)
    .filter(
      (scenario) =>
        !(scenario.checks ?? []).some(
          (check) => (check.category ?? 'acceptance') === 'acceptance' && !check.expectFailure,
        ),
    )
    .map((scenario) => `必过场景缺少本次验收（acceptance）检查：${scenario.scenario}`)
}

function acceptanceItemCheckIssues(
  plan: VerificationPlan,
  items: readonly { readonly id: string }[],
): string[] {
  if (!plan.scenarios.some((scenario) => (scenario.checks ?? []).length > 0)) return []
  const issues: string[] = []
  for (const item of items) {
    const scenarios = plan.scenarios.filter(
      (scenario) => scenario.required && (scenario.acceptanceIds ?? []).includes(item.id),
    )
    const referenced = scenarios.filter((scenario) => (scenario.checks ?? []).length > 0)
    if (referenced.length === 0) continue
    if (
      referenced.some((scenario) =>
        (scenario.checks ?? []).some(
          (check) => (check.category ?? 'acceptance') === 'acceptance' && !check.expectFailure,
        ),
      )
    ) {
      continue
    }
    issues.push(
      `验收项 ${item.id} 缺少正向验收检查：${scenarios.map((scenario) => scenario.scenario).join('、')}`,
    )
  }
  return issues
}

const BUILTIN_MODULES = new Set<string>(builtinModules)

export const MAX_VERIFICATION_COMMANDS = 30

export interface VerificationPlanProject {
  readonly dependencies: readonly string[]
}

export function validatePlanModuleDependencies(
  plan: VerificationPlan,
  project: VerificationPlanProject,
): string[] {
  const installed = new Set(project.dependencies)
  const issues: string[] = []
  for (const scenario of plan.scenarios) {
    for (const check of scenario.checks ?? []) {
      for (const name of moduleSpecifiersOf(check.argv.join(' '))) {
        if (name.startsWith('.') || name.startsWith('/') || name.startsWith('node:')) continue
        if (BUILTIN_MODULES.has(name.split('/')[0] ?? name)) continue
        const root = name.startsWith('@')
          ? name.split('/').slice(0, 2).join('/')
          : (name.split('/')[0] ?? name)
        if (installed.has(root)) continue
        issues.push(`测试方案命令依赖未安装的模块：${root}（${check.label}）`)
      }
    }
  }
  return issues
}

function moduleSpecifiersOf(text: string): string[] {
  const names = new Set<string>()
  for (const pattern of [
    /require\(\s*['"]([^'"]+)['"]\s*\)/g,
    /from\s+['"]([^'"]+)['"]/g,
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]) {
    for (const match of text.matchAll(pattern)) {
      if (match[1] !== undefined) names.add(match[1])
    }
  }
  return [...names]
}

export function verificationControlReadinessIssues(plan: VerificationPlan): string[] {
  const required = plan.scenarios.filter((scenario) => scenario.required)
  if (!required.some((scenario) => (scenario.checks ?? []).length > 0)) return []
  const hasAnyControl = plan.scenarios.some((scenario) =>
    (scenario.checks ?? []).some((check) => check.expectFailure),
  )
  const issues: string[] = []
  for (const scenario of required) {
    const checks = scenario.checks ?? []
    if (checks.length === 0) continue
    if (hasAnyControl && !checks.some((check) => check.expectFailure)) {
      issues.push(`必过场景缺少自己的错误对照：${scenario.scenario}`)
    }
    if (!checks.some((check) => !check.expectFailure)) {
      issues.push(`必过场景缺少正向验收检查：${scenario.scenario}`)
    }
  }
  return issues
}

export function verificationPlanBudgetIssues(plan: VerificationPlan): string[] {
  const required = plan.scenarios.filter((scenario) => scenario.required).length
  const minimum = required * 2
  if (minimum <= MAX_VERIFICATION_COMMANDS) return []
  return [
    `必过场景 ${required} 个：每个 required 场景至少一条正向检查加一条错误对照，至少需要 ${minimum} 条命令，超过 ${MAX_VERIFICATION_COMMANDS} 条上限；请合并同类场景，必过场景不超过 ${Math.floor(MAX_VERIFICATION_COMMANDS / 2)} 个`,
  ]
}

export function validateRequirementVerificationPlan(
  analysis: {
    readonly scenarios: readonly string[]
    readonly acceptanceCriteria: readonly string[]
    readonly businessRules?: readonly string[] | undefined
    readonly exceptions?: readonly string[] | undefined
    readonly businessPoints?: readonly { readonly id: string }[] | undefined
    readonly acceptanceItems?: readonly { readonly id: string }[] | undefined
  },
  plan: VerificationPlan,
): string[] {
  const points = analysis.businessPoints ?? []
  const items = analysis.acceptanceItems ?? []
  const issues =
    points.length > 0
      ? [
          ...validateStructuredPlanRefs(plan, points, items),
          ...validateStructuredPlanCoverage(plan, points, items),
        ]
      : validatePlanCoverage(analysis, {
          verdict: 'pass',
          blocking: [],
          findings: [],
          summary: '',
          verificationPlan: plan.scenarios,
        })
  issues.push(...acceptanceCategoryIssues(plan))
  issues.push(...acceptanceItemCheckIssues(plan, items))
  for (const rule of analysis.businessRules ?? []) {
    if (!planReferences(plan, rule)) issues.push(`测试方案缺少业务规则：${rule}`)
  }
  for (const item of analysis.exceptions ?? []) {
    if (!planReferences(plan, item)) issues.push(`测试方案缺少异常与边界：${item}`)
  }
  if (plan.scenarios.some((scenario) => (scenario.checks ?? []).length > 0)) {
    issues.push(...validateExceptionMarkers(analysis.exceptions ?? [], plan))
    issues.push(...verificationControlReadinessIssues(plan))
  }
  issues.push(...verificationPlanBudgetIssues(plan))
  return issues
}

export interface VerificationPlanChange {
  readonly previousDigest: string
  readonly currentDigest: string
  readonly removedChecks: readonly string[]
  readonly addedChecks: readonly string[]
  readonly changedChecks: readonly string[]
  readonly removedRequiredScenarios: readonly string[]
  readonly removedPointIds: readonly string[]
  readonly removedAcceptanceIds: readonly string[]
}

function canonicalPlanScenarios(plan: VerificationPlan): unknown {
  return plan.scenarios.map((scenario) => ({
    scenario: scenario.scenario,
    acceptanceCriterion: scenario.acceptanceCriterion,
    method: scenario.method,
    required: scenario.required,
    pointIds: scenario.pointIds ?? [],
    acceptanceIds: scenario.acceptanceIds ?? [],
    checks: (scenario.checks ?? []).map((check) => ({
      label: check.label,
      argv: check.argv,
      expectedOutput: check.expectedOutput,
      expectFailure: check.expectFailure,
      category: check.category ?? 'acceptance',
    })),
  }))
}

function verificationPlanDigest(plan: VerificationPlan): string {
  return createHash('sha256')
    .update(JSON.stringify({ scenarios: canonicalPlanScenarios(plan) }))
    .digest('hex')
}

function verificationCheckSignature(check: VerificationCheckPlan): string {
  return JSON.stringify({
    argv: check.argv,
    expectedOutput: check.expectedOutput,
    expectFailure: check.expectFailure,
    category: check.category ?? 'acceptance',
  })
}

function verificationCheckLabels(plan: VerificationPlan): string[] {
  return plan.scenarios.flatMap((scenario) => (scenario.checks ?? []).map((check) => check.label))
}

function missingFrom(before: readonly string[], after: readonly string[]): string[] {
  const current = new Set(after)
  return [...new Set(before)].filter((item) => !current.has(item))
}

/** 同一候选在两次验证 attempt 之间的测试方案变化；相同返回 null。 */
export function verificationPlanChange(
  previous: VerificationPlan,
  current: VerificationPlan,
): VerificationPlanChange | null {
  const previousDigest = verificationPlanDigest(previous)
  const currentDigest = verificationPlanDigest(current)
  if (previousDigest === currentDigest) return null
  const requiredScenarios = (plan: VerificationPlan): string[] =>
    plan.scenarios.filter((scenario) => scenario.required).map((scenario) => scenario.scenario)
  const ids = (plan: VerificationPlan, key: 'pointIds' | 'acceptanceIds'): string[] =>
    plan.scenarios.flatMap((scenario) => scenario[key] ?? [])
  const checksOf = (plan: VerificationPlan): Map<string, VerificationCheckPlan> =>
    new Map(
      plan.scenarios.flatMap((scenario) =>
        (scenario.checks ?? []).map((check): [string, VerificationCheckPlan] => [
          check.label,
          check,
        ]),
      ),
    )
  const beforeChecks = checksOf(previous)
  const afterChecks = checksOf(current)
  const changedChecks = [...beforeChecks.keys()].filter((label) => {
    const before = beforeChecks.get(label)
    const after = afterChecks.get(label)
    if (before === undefined || after === undefined) return false
    return verificationCheckSignature(before) !== verificationCheckSignature(after)
  })
  return {
    previousDigest,
    currentDigest,
    removedChecks: missingFrom(verificationCheckLabels(previous), verificationCheckLabels(current)),
    addedChecks: missingFrom(verificationCheckLabels(current), verificationCheckLabels(previous)),
    changedChecks,
    removedRequiredScenarios: missingFrom(requiredScenarios(previous), requiredScenarios(current)),
    removedPointIds: missingFrom(ids(previous, 'pointIds'), ids(current, 'pointIds')),
    removedAcceptanceIds: missingFrom(
      ids(previous, 'acceptanceIds'),
      ids(current, 'acceptanceIds'),
    ),
  }
}

/** 需求正文用 `identifier（中文说明）` 形式点名的业务字段（如 state（状态标识））。 */
export function requirementFieldTokens(text: string): string[] {
  const tokens: string[] = []
  for (const match of text.matchAll(
    /([A-Za-z][A-Za-z0-9_]{2,})\s*[（(][^）)]*[\u4e00-\u9fff][^）)]*[）)]/g,
  )) {
    const token = match[1]
    if (token !== undefined && !tokens.includes(token)) tokens.push(token)
  }
  return tokens
}

/** 需求点名了业务字段，但必过场景的 evidence 一个字段 token 都没有 → 返回阻断原因。 */
export function missingFieldEvidence(
  plan: VerificationPlan,
  scenarios: readonly {
    readonly scenario: string
    readonly evidence: string
    readonly checks?: readonly { readonly output: string }[]
  }[],
  tokens: readonly string[],
): string | null {
  if (tokens.length === 0) return null
  const required = new Set(
    plan.scenarios.filter((scenario) => scenario.required).map((scenario) => scenario.scenario),
  )
  const evidence = scenarios
    .filter((scenario) => required.has(scenario.scenario))
    .map((scenario) =>
      [scenario.evidence, ...(scenario.checks ?? []).map((check) => check.output)].join('\n'),
    )
    .join('\n')
  if (tokens.some((token) => evidence.includes(token))) return null
  return `必过场景的证据未包含需求点名的业务字段取值（${tokens.join('、')}）；请补充字段级可核对证据`
}

export function needsExecutionPreparation(plan: VerificationPlan): boolean {
  return plan.scenarios.every((scenario) => (scenario.checks ?? []).length === 0)
}

function lastPreparationPayload(raw: string): unknown {
  let found: unknown
  for (let index = raw.indexOf('{'); index >= 0; index = raw.indexOf('{', index + 1)) {
    try {
      const value: unknown = parseJsonLoose(raw.slice(index), '测试执行准备')
      const record = asRecord(value, '测试执行准备')
      if (
        Array.isArray(record['scenarios']) &&
        record['scenarios'].some((item) => {
          const scenario = asRecord(item, '测试执行准备场景')
          return Array.isArray(scenario['checks']) && scenario['checks'].length > 0
        })
      ) {
        found = value
      }
    } catch {
      continue
    }
  }
  if (found === undefined) throw new MalformedError('测试执行准备没有可解析的 scenarios JSON')
  return found
}

function canonicalScenarioName(name: string, design: VerificationPlan): string {
  const trimmed = name.trim()
  if (design.scenarios.some((scenario) => scenario.scenario === trimmed)) return trimmed
  const prefixed = design.scenarios.filter(
    (scenario) => scenario.scenario !== '' && trimmed.startsWith(scenario.scenario),
  )
  const [only] = prefixed
  if (prefixed.length === 1 && only) return only.scenario
  return trimmed
}

export function parseVerificationCheckPreparation(
  raw: string,
  design: VerificationPlan,
): VerificationPlan {
  const data = asRecord(lastPreparationPayload(raw), '测试执行准备')
  if (!Array.isArray(data['scenarios'])) {
    throw new MalformedError('测试执行准备必须给出 scenarios 数组')
  }
  const byScenario = new Map<string, unknown>()
  for (const item of data['scenarios']) {
    const record = asRecord(item, 'scenarios[]')
    const name = nonEmpty(record['scenario'], 'scenarios[].scenario')
    const canonical = canonicalScenarioName(name, design)
    if (byScenario.has(canonical)) throw new MalformedError(`执行准备重复场景：${canonical}`)
    byScenario.set(canonical, record['checks'])
  }
  const rawReason = data['change_reason'] ?? data['changeReason']
  const merged = {
    scenarios: design.scenarios.map((scenario) => ({
      scenario: scenario.scenario,
      acceptance_criterion: scenario.acceptanceCriterion,
      method: scenario.method,
      required: scenario.required,
      ...(scenario.pointIds ? { point_ids: scenario.pointIds } : {}),
      ...(scenario.acceptanceIds ? { acceptance_ids: scenario.acceptanceIds } : {}),
      checks: byScenario.get(scenario.scenario) ?? [],
    })),
    ...(typeof rawReason === 'string' && rawReason.trim() !== ''
      ? { change_reason: rawReason }
      : {}),
  }
  for (const name of byScenario.keys()) {
    if (!design.scenarios.some((scenario) => scenario.scenario === name)) {
      throw new MalformedError(`执行准备引用了不存在的场景：${name}`)
    }
  }
  return parseRequirementVerificationPlan(JSON.stringify(merged))
}

export interface VerificationCheckRun {
  readonly label: string
  readonly argv: readonly string[]
  readonly expectFailure?: boolean
  readonly category?: VerificationCheckCategory
  readonly materialsSha256?: string
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly durationMs: number
  readonly output: string
  readonly guidance?: string
  readonly reusedFrom?: string
  readonly originalDurationMs?: number
}

export interface VerificationArtifact {
  readonly requirementVersion: number
  readonly analysisVersion?: number
  readonly candidateSha256: string
  readonly workspace: string
}

export interface VerificationEnvironment {
  readonly platform: string
  readonly nodeVersion: string
  readonly startedAt: string
}

export interface VerificationScenarioRun {
  readonly scenario: string
  readonly acceptanceCriterion: string
  readonly status: 'pass' | 'fail'
  readonly evidence: string
  readonly checks: readonly VerificationCheckRun[]
}

export interface VerificationResult {
  readonly verdict: 'passed' | 'failed'
  readonly summary: string
  readonly artifact: VerificationArtifact
  readonly scenarios: readonly VerificationScenarioRun[]
  readonly checks: readonly VerificationCheckRun[]
  readonly failures: readonly string[]
  readonly environment: VerificationEnvironment
  readonly finishedAt: string
}

function outputContains(output: string, expected: string): boolean {
  const needle = normalizeEvidence(expected)
  if (!needle) return true
  return normalizeEvidence(output).includes(needle)
}

const UNRELATED_FAILURES: readonly RegExp[] = [
  /Cannot find module/i,
  /ERR_MODULE_NOT_FOUND/,
  /MODULE_NOT_FOUND/,
  /command not found/i,
  /ERR_PNPM_NO_SCRIPT/,
  /Missing script/i,
  /SyntaxError/,
  /ReferenceError/,
]

const GUIDANCE_LIMIT = 1200

function guidanceOf(run: VerificationCheckRun): string {
  const guidance = (run.guidance ?? '').replace(/\s+/gu, ' ').trim()
  if (guidance === '') return ''
  const text =
    guidance.length <= GUIDANCE_LIMIT ? guidance : `${guidance.slice(0, GUIDANCE_LIMIT)}…`
  return `；检查脚本：${text}`
}

const FAILURE_OUTPUT_LIMIT = 400

function failureOutput(output: string): string {
  const text = output.replace(/\s+/gu, ' ').trim()
  if (text === '') return ''
  const tail = text.length <= FAILURE_OUTPUT_LIMIT ? text : text.slice(-FAILURE_OUTPUT_LIMIT)
  return `；输出：${tail}`
}

function judgeCheck(check: VerificationCheckPlan, run: VerificationCheckRun): string | null {
  if (run.aborted) return `测试命令被中止：${check.label}${failureOutput(run.output)}`
  if (run.timedOut) return `测试命令超时：${check.label}${failureOutput(run.output)}`
  if (check.expectFailure) {
    if (run.exitCode === null) return `错误对照没有真实退出码，不能证明其失败：${check.label}`
    if (run.exitCode === 0) return `错误对照预期失败但命令成功：${check.label}`
    if (check.expectedOutput !== '' && !outputContains(run.output, check.expectedOutput)) {
      return `错误对照的失败输出缺少预期片段：${check.label}（预期 ${check.expectedOutput}）`
    }
    if (UNRELATED_FAILURES.some((pattern) => pattern.test(run.output))) {
      return `错误对照的失败不是目标业务断言：${check.label}`
    }
    return null
  }
  if (run.exitCode !== 0) {
    return `测试命令失败：${check.label}（退出码 ${run.exitCode === null ? 'null' : run.exitCode}）${failureOutput(run.output)}${guidanceOf(run)}`
  }
  if (!outputContains(run.output, check.expectedOutput)) {
    return `测试命令输出缺少预期片段：${check.label}（预期 ${check.expectedOutput}）${failureOutput(run.output)}${guidanceOf(run)}`
  }
  return null
}

function scenarioControlIssues(
  planned: VerificationPlanScenario,
  hasAnyControl: boolean,
): string[] {
  if (!planned.required) return []
  const checks = planned.checks ?? []
  const issues: string[] = []
  if (hasAnyControl && !checks.some((check) => check.expectFailure)) {
    issues.push(`必过场景缺少自己的错误对照：${planned.scenario}`)
  }
  if (checks.length > 0 && !checks.some((check) => !check.expectFailure)) {
    issues.push(`必过场景缺少正向验收检查：${planned.scenario}`)
  }
  return issues
}

export function judgeVerificationResult(input: {
  readonly plan: VerificationPlan
  readonly artifact: VerificationArtifact
  readonly checks: readonly VerificationCheckRun[]
  readonly environment: VerificationEnvironment
  readonly finishedAt: string
}): VerificationResult {
  const byLabel = new Map(input.checks.map((run) => [run.label, run]))
  const failures: string[] = []
  const scenarios: VerificationScenarioRun[] = []
  const hasAnyControl = input.plan.scenarios.some((scenario) =>
    (scenario.checks ?? []).some((check) => check.expectFailure),
  )
  for (const planned of input.plan.scenarios) {
    const runs: VerificationCheckRun[] = []
    const issues = (planned.checks ?? []).map((check) => {
      const run = byLabel.get(check.label)
      if (!run) return `缺少测试命令执行结果：${check.label}`
      runs.push(run)
      return judgeCheck(check, run)
    })
    if ((planned.checks ?? []).length === 0)
      issues.push(`测试场景没有可执行命令：${planned.scenario}`)
    issues.push(...scenarioControlIssues(planned, hasAnyControl))
    const problems = issues.filter((issue): issue is string => issue !== null)
    failures.push(...problems)
    scenarios.push({
      scenario: planned.scenario,
      acceptanceCriterion: planned.acceptanceCriterion,
      status: problems.length > 0 ? 'fail' : 'pass',
      evidence: runs[0] ? normalizeEvidence(runs[0].output).slice(0, 200) : '',
      checks: runs,
    })
  }
  const verdict: VerificationResult['verdict'] = failures.length === 0 ? 'passed' : 'failed'
  return {
    verdict,
    summary:
      verdict === 'passed'
        ? `测试通过：${scenarios.length} 个业务场景、${input.checks.length} 条命令符合正向/错误对照预期`
        : `测试失败：${failures[0]}${failures.length > 1 ? ` 等 ${failures.length} 项问题` : ''}`,
    artifact: input.artifact,
    scenarios,
    checks: input.checks,
    failures,
    environment: input.environment,
    finishedAt: input.finishedAt,
  }
}

export interface VerificationEvidenceRun {
  readonly label: string
  readonly expectFailure: boolean
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly output: string
}

export interface VerificationEvidence {
  readonly requirementVersion: number
  readonly analysisVersion: number
  readonly candidateSha256: string
  readonly reportSha256: string
  readonly verdict: 'passed' | 'failed'
  readonly runs: readonly VerificationEvidenceRun[]
}

export interface TraceabilityIdentity {
  readonly requirementVersion: number
  readonly analysisVersion: number
  readonly candidateSha256: string
  readonly reportSha256: string
}

export type AcceptanceEvidenceStatus = 'verified' | 'failed' | 'pending' | 'stale'

export interface AcceptanceEvidenceCheck {
  readonly label: string
  readonly category: VerificationCheckCategory
  readonly expectFailure: boolean
  readonly status: 'pass' | 'fail' | 'missing'
  readonly evidence: string
}

export interface AcceptanceEvidenceRow {
  readonly acceptanceId: string
  readonly criterion: string
  readonly scenario: string
  readonly checks: readonly AcceptanceEvidenceCheck[]
  readonly status: AcceptanceEvidenceStatus
  readonly detail: string
  readonly requirementVersion: number
  readonly analysisVersion: number
  readonly candidateSha256: string
  readonly reportSha256: string
}

export function verificationTraceability(input: {
  readonly acceptanceItems: readonly {
    readonly id: string
    readonly given?: string | undefined
    readonly when?: string | undefined
    readonly then?: string | undefined
  }[]
  readonly plan: VerificationPlan
  readonly evidence: VerificationEvidence | null
  readonly current: TraceabilityIdentity
}): AcceptanceEvidenceRow[] {
  const { evidence, current } = input
  const sameIdentity =
    evidence !== null &&
    evidence.requirementVersion === current.requirementVersion &&
    evidence.analysisVersion === current.analysisVersion &&
    evidence.candidateSha256 === current.candidateSha256 &&
    evidence.reportSha256 === current.reportSha256
  const runByLabel = new Map((evidence?.runs ?? []).map((run) => [run.label, run]))
  return input.acceptanceItems.map((item) => {
    const scenario = input.plan.scenarios.find(
      (candidate) => candidate.required && (candidate.acceptanceIds ?? []).includes(item.id),
    )
    const checks = (scenario?.checks ?? []).map((check): AcceptanceEvidenceCheck => {
      const run = runByLabel.get(check.label)
      if (!run) {
        return {
          label: check.label,
          category: check.category ?? 'acceptance',
          expectFailure: check.expectFailure,
          status: 'missing',
          evidence: '',
        }
      }
      const passed = check.expectFailure
        ? !run.timedOut && !run.aborted && run.exitCode !== null && run.exitCode !== 0
        : !run.timedOut && !run.aborted && run.exitCode === 0
      return {
        label: check.label,
        category: check.category ?? 'acceptance',
        expectFailure: check.expectFailure,
        status: passed ? 'pass' : 'fail',
        evidence: normalizeEvidence(run.output).slice(0, 200),
      }
    })
    const criterion = [item.given, item.when, item.then].filter(Boolean).join('；')
    const identity = evidence ?? {
      requirementVersion: current.requirementVersion,
      analysisVersion: current.analysisVersion,
      candidateSha256: current.candidateSha256,
      reportSha256: '',
    }
    let status: AcceptanceEvidenceStatus = 'verified'
    let detail = '已关联执行证据'
    if (!evidence) {
      status = 'pending'
      detail = '缺少本轮执行证据，保持待验证'
    } else if (!sameIdentity) {
      status = 'stale'
      detail = '证据对应旧需求、旧分析、旧候选或旧报告，仅作历史'
    } else if (checks.length === 0) {
      status = 'pending'
      detail = '报告没有对应场景的可核对检查，保持待验证'
    } else if (evidence.verdict !== 'passed' || checks.some((check) => check.status !== 'pass')) {
      status = 'failed'
      detail = '执行证据显示验收未通过'
    }
    return {
      acceptanceId: item.id,
      criterion,
      scenario: scenario?.scenario ?? '',
      checks,
      status,
      detail,
      requirementVersion: identity.requirementVersion,
      analysisVersion: identity.analysisVersion,
      candidateSha256: identity.candidateSha256,
      reportSha256: identity.reportSha256,
    }
  })
}
