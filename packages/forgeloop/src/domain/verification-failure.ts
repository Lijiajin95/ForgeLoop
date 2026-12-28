import type { VerificationCheckRun } from './verification.js'

export const VERIFICATION_FAILURE_KINDS = [
  'implementation_defect',
  'test_error',
  'environment_error',
  'insufficient_evidence',
  'requirement_dispute',
  'undetermined',
] as const

export type VerificationFailureKind = (typeof VERIFICATION_FAILURE_KINDS)[number]

export interface VerificationFailureClassification {
  readonly kind: VerificationFailureKind
  readonly reasons: readonly string[]
  readonly evidence: readonly string[]
  readonly requiresCodeChange: boolean
  readonly guidance: string
}

export interface VerificationFailureInput {
  readonly blocking: readonly string[]
  readonly commandRuns: readonly VerificationCheckRun[]
  readonly failedScenarios?: readonly string[]
  readonly coverageIssues?: readonly string[]
  readonly evidenceIssues?: readonly string[]
  readonly integrityIssues?: readonly string[]
  readonly controlIssues?: readonly string[]
  readonly materialIssues?: readonly string[]
  readonly environmentIssues?: readonly string[]
}

type FailedRun = VerificationCheckRun & { readonly exitCode: number }

const CONCRETE_ASSERTION_SIGNATURES = [
  /AssertionError/i,
  /\bexpected\b[\s\S]{0,120}\b(?:to|but|actual|received)\b/i,
  /\bactual\s*:\s*/i,
  /not ok \d+/i,
]

const ASSERTION_SIGNATURES = [...CONCRETE_ASSERTION_SIGNATURES, /\bFAIL(?:ED)?\b/, /✕|×/]

const RUNTIME_FAILURE_SIGNATURES = [
  /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|EvalError|URIError)\b/u,
  /\bUnhandled(?:PromiseRejection|Rejection)\b/iu,
]

const ENVIRONMENT_SIGNATURES = [
  /\bspawn\s+[^\s]+\s+ENOENT\b/iu,
  /\bexec:\s*["']?[^"'\s]+["']?:\s*executable file not found\b/iu,
  /\b(?:sh|bash|zsh|dash|env):\s*(?:line\s*)?\d*:?\s*[^\s:]+:\s*(?:command\s+)?not found\b/iu,
  /\b[^\s:]+:\s*command not found\b/iu,
  /\berror while loading shared libraries\b/iu,
  /\b(?:EACCES|EPERM)\b[^\n]{0,80}\b(?:spawn|exec)\b/iu,
]

const TEST_FILE_NAME = /\.(?:test|spec)\.[cm]?[jt]sx?$/u
const REPORTED_TEST_FILE =
  /^[ \t]*(?:[✓✔×✕❯]|FAIL|PASS)[ \t]+((?:\.\/)?[^\s>]+\.(?:test|spec)\.[cm]?[jt]sx?)\b/gmu
const FAILED_TEST_FILE = /^[ \t]*FAIL[ \t]+((?:\.\/)?[^\s>]+\.(?:test|spec)\.[cm]?[jt]sx?)\b/gmu

function hasAssertionSignature(output: string): boolean {
  return ASSERTION_SIGNATURES.some((pattern) => pattern.test(output))
}

function hasConcreteAssertionSignature(output: string): boolean {
  return CONCRETE_ASSERTION_SIGNATURES.some((pattern) => pattern.test(output))
}

function hasConcreteFailureEvidence(output: string): boolean {
  return (
    hasConcreteAssertionSignature(output) ||
    RUNTIME_FAILURE_SIGNATURES.some((pattern) => pattern.test(output))
  )
}

function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;]*m/gu, '')
}

function failureRegion(output: string): string {
  const clean = stripAnsi(output)
  const failed = clean.search(/\bFailed Tests\s+\d+/u)
  if (failed >= 0) return clean.slice(failed)
  const firstFail = clean.search(/^[ \t]*FAIL[ \t]+\S+/mu)
  return firstFail >= 0 ? clean.slice(firstFail) : clean
}

function failureExcerpt(output: string): string {
  const text = failureRegion(output).replace(/\s+/gu, ' ').trim()
  return text.length <= 400 ? text : text.slice(0, 400)
}

function environmentSignal(run: FailedRun): string | null {
  if (run.exitCode === 127 || run.exitCode === 126) {
    return `退出码 ${run.exitCode}（命令不可执行或依赖缺失）`
  }
  const region = failureRegion(run.output)
  for (const pattern of ENVIRONMENT_SIGNATURES) {
    const match = pattern.exec(region)
    if (match !== null) {
      return `输出命中环境故障：${match[0].trim().slice(0, 200)}`
    }
  }
  return null
}

function normalizeTestPath(path: string): string {
  return path.replace(/^\.\//u, '').replace(/\\/gu, '/').replace(/\/+/gu, '/')
}

function targetTestFilters(argv: readonly string[]): string[] {
  const targets: string[] = []
  for (const [index, arg] of argv.entries()) {
    if (arg.startsWith('-')) continue
    const isFile = TEST_FILE_NAME.test(arg)
    if (!isFile && !/(?:^|\/)tests?\//u.test(arg)) continue
    const previous = argv[index - 1]
    if (previous !== undefined && previous.startsWith('-') && previous !== '--' && !isFile) {
      continue
    }
    targets.push(arg)
  }
  return targets
}

function matchesTarget(file: string, target: string): boolean {
  const normalizedFile = normalizeTestPath(file)
  const normalizedTarget = normalizeTestPath(target)
  if (TEST_FILE_NAME.test(normalizedTarget)) {
    return (
      normalizedFile === normalizedTarget ||
      normalizedFile.endsWith(`/${normalizedTarget}`) ||
      normalizedTarget.endsWith(`/${normalizedFile}`)
    )
  }
  const directory = normalizedTarget.endsWith('/') ? normalizedTarget : `${normalizedTarget}/`
  return (
    normalizedFile === normalizedTarget ||
    normalizedFile.startsWith(directory) ||
    normalizedFile.includes(`/${directory}`)
  )
}

function ignoredTargetFilter(
  run: VerificationCheckRun,
): { targets: string[]; failed: string[]; reported: number } | null {
  const targets = targetTestFilters(run.argv)
  if (targets.length === 0) return null
  const clean = stripAnsi(run.output)
  const failed = unique(
    [...clean.matchAll(FAILED_TEST_FILE)].map((match) =>
      normalizeTestPath(match.slice(1).join('')),
    ),
  )
  if (failed.length === 0) return null
  if (failed.some((file) => targets.some((target) => matchesTarget(file, target)))) return null
  const reported = unique(
    [...clean.matchAll(REPORTED_TEST_FILE)].map((match) =>
      normalizeTestPath(match.slice(1).join('')),
    ),
  )
  return { targets, failed, reported: reported.length }
}

function unique(items: readonly string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter((item) => item.length > 0))]
}

function runEvidence(run: VerificationCheckRun): string {
  if (run.aborted) return `${run.label}（被中止）`
  if (run.timedOut) return `${run.label}（超时）`
  if (run.exitCode === null) return `${run.label}: ${run.output.slice(0, 200)}`
  return `${run.label}（退出码 ${run.exitCode}）`
}

const COMMANDS_NOT_EXECUTED = '测试 Agent 没有通过工具执行方案中的命令'

function unexecutedCommandsFailure(
  input: VerificationFailureInput,
  blocking: readonly string[],
): VerificationFailureClassification | null {
  if (input.commandRuns.length > 0) return null
  if (!blocking.some((item) => item.includes(COMMANDS_NOT_EXECUTED))) return null
  return {
    kind: 'test_error',
    reasons: blocking,
    evidence: ['方案命令未执行'],
    requiresCodeChange: false,
    guidance:
      '测试 Agent 没有执行方案命令（工具调用、会话或验证现场问题）；保持同一候选与测试方案，修正测试执行条件后复验，不要求研发改代码。',
  }
}

function ignoredFilterFailure(
  blocking: readonly string[],
  failedRuns: readonly VerificationCheckRun[],
): VerificationFailureClassification | null {
  const ignoredFilters: Array<{
    run: VerificationCheckRun
    filter: NonNullable<ReturnType<typeof ignoredTargetFilter>>
  }> = []
  for (const run of failedRuns) {
    const filter = ignoredTargetFilter(run)
    if (filter !== null) ignoredFilters.push({ run, filter })
  }
  if (ignoredFilters.length === 0) return null
  return {
    kind: 'test_error',
    reasons: [
      ...blocking,
      ...ignoredFilters.map(
        ({ run, filter }) =>
          `验证命令没有按定向过滤执行：${run.label} 目标是 ${filter.targets.join('、')}，输出中的失败测试是 ${filter.failed.join('、')}`,
      ),
    ],
    evidence: ignoredFilters.map(
      ({ run, filter }) =>
        `${runEvidence(run)}；过滤目标 ${filter.targets.join('、')}；失败测试 ${filter.failed.join('、')}；输出共列出 ${filter.reported} 个测试文件`,
    ),
    requiresCodeChange: false,
    guidance:
      '验证命令没有按定向过滤执行（例如把测试文件放在 `--` 之后）；修正命令过滤后在同一候选复验，不要求研发改代码。',
  }
}

function derivedEnvironmentFailure(
  blocking: readonly string[],
  failedRuns: readonly FailedRun[],
): VerificationFailureClassification | null {
  const environmentRuns = failedRuns
    .map((run) => ({ run, signal: environmentSignal(run) }))
    .filter((item): item is { run: FailedRun; signal: string } => item.signal !== null)
  const concreteFailure = failedRuns.some((run) => hasConcreteFailureEvidence(run.output))
  if (
    environmentRuns.length === 0 ||
    concreteFailure ||
    environmentRuns.length !== failedRuns.length
  ) {
    return null
  }
  return {
    kind: 'environment_error',
    reasons: [
      ...blocking,
      ...environmentRuns.map(
        ({ run, signal }) => `环境依赖或执行器故障：${run.label}（${signal}）`,
      ),
    ],
    evidence: environmentRuns.map(({ run, signal }) => `${runEvidence(run)}：${signal}`),
    requiresCodeChange: false,
    guidance:
      '命令依赖或执行器缺失属于环境故障；先恢复环境，再按同一候选与验证方案复验，不要求研发改代码。',
  }
}

function noExitCodeFailure(
  blocking: readonly string[],
  noExitCode: readonly VerificationCheckRun[],
  failedRuns: readonly FailedRun[],
): VerificationFailureClassification | null {
  if (noExitCode.length === 0) return null
  if (failedRuns.some((run) => hasConcreteFailureEvidence(run.output))) return null
  if (failedRuns.some((run) => environmentSignal(run) === null)) return null
  return {
    kind: 'environment_error',
    reasons: [...blocking, ...noExitCode.map((run) => `测试命令未取得退出码：${run.label}`)],
    evidence: noExitCode.map(runEvidence),
    requiresCodeChange: false,
    guidance: '命令无法启动或执行器异常；恢复环境后按同一方案复验，不要求研发改代码。',
  }
}

function executionContextFailure(
  input: VerificationFailureInput,
  blocking: readonly string[],
): VerificationFailureClassification | null {
  const aborted = input.commandRuns.filter((run) => run.aborted)
  if (aborted.length > 0) {
    return {
      kind: 'undetermined',
      reasons: [...blocking, ...aborted.map((run) => `测试命令被中止：${run.label}`)],
      evidence: aborted.map(runEvidence),
      requiresCodeChange: false,
      guidance: '验证被停止或中断；先核对现场与副作用，确认后再复验，不要求研发改代码。',
    }
  }
  const timedOut = input.commandRuns.filter((run) => run.timedOut)
  if (timedOut.length > 0) {
    return {
      kind: 'undetermined',
      reasons: [...blocking, ...timedOut.map((run) => `测试命令超时：${run.label}`)],
      evidence: timedOut.map(runEvidence),
      requiresCodeChange: false,
      guidance: '先诊断超时属于环境、用例等待还是实现挂起；取得依据前不要求研发改代码，也不放行。',
    }
  }
  const integrityIssues = input.integrityIssues ?? []
  if (integrityIssues.length > 0) {
    return {
      kind: 'test_error',
      reasons: [...blocking, ...integrityIssues],
      evidence: unique(integrityIssues),
      requiresCodeChange: false,
      guidance: '固定候选被验证过程改变；保留原始记录，修正测试材料后在同一候选复验。',
    }
  }
  const controlIssues = input.controlIssues ?? []
  if (controlIssues.length > 0) {
    return {
      kind: 'test_error',
      reasons: [...blocking, ...controlIssues],
      evidence: unique(controlIssues),
      requiresCodeChange: false,
      guidance:
        '必过用例没有证明能发现对应错误行为；修订用例与敏感性对照，按测试修订流程复核后复验。',
    }
  }
  return null
}

function preBusinessFailure(
  input: VerificationFailureInput,
  blocking: readonly string[],
): VerificationFailureClassification | null {
  const unexecuted = unexecutedCommandsFailure(input, blocking)
  if (unexecuted) return unexecuted
  const environmentIssues = input.environmentIssues ?? []
  if (environmentIssues.length > 0) {
    return {
      kind: 'environment_error',
      reasons: unique(environmentIssues),
      evidence: unique(environmentIssues),
      requiresCodeChange: false,
      guidance: '先恢复依赖、宿主或外部服务；按环境依据复验同一候选，旧异常与未验证状态保留。',
    }
  }
  const contextFailure = executionContextFailure(input, blocking)
  if (contextFailure !== null) return contextFailure
  // 归到测试材料错误，让 Agent 改脚本，而不是让研发去改实现。
  // 只在“确实失败”且“没有任何业务断言失败”时才这样归类：对照组正常输出里的同类文本、
  // 或被别的命令的业务断言遮蔽时，不能把真实缺陷判成测试材料问题。
  const failedRuns = input.commandRuns.filter(
    (run): run is FailedRun =>
      !run.aborted &&
      !run.timedOut &&
      run.exitCode !== null &&
      run.exitCode !== 0 &&
      run.expectFailure !== true,
  )
  const hasAssertionFailure = failedRuns.some((run) => hasAssertionSignature(run.output))
  const ignored = ignoredFilterFailure(blocking, failedRuns)
  if (ignored !== null) return ignored
  // 这是测试材料写法问题，不是候选业务缺陷。
  if (!hasAssertionFailure) {
    const moduleErrors = failedRuns.filter((run) =>
      /Cannot find module '[^']*\/src\/[^']*\.js'|ERR_MODULE_NOT_FOUND[^\n]*\/src\//.test(
        run.output,
      ),
    )
    if (moduleErrors.length > 0) {
      return {
        kind: 'test_error',
        reasons: [
          ...blocking,
          ...moduleErrors.map((run) => `验证脚本引用了不存在的源码模块：${run.label}`),
        ],
        evidence: moduleErrors.map(runEvidence),
        requiresCodeChange: false,
        guidance:
          '验证脚本不要直接 import 源码目录的 .ts 或按 .js 解析源码；改用 npm 脚本、已构建的 lib/dist 入口或测试运行器，在同一候选复验。',
      }
    }
  }
  const scriptErrors = hasAssertionFailure
    ? []
    : failedRuns.filter((run) =>
        /require is not defined in ES module scope|ERR_REQUIRE_ESM/.test(run.output),
      )
  if (scriptErrors.length > 0) {
    return {
      kind: 'test_error',
      reasons: [...blocking, ...scriptErrors.map((run) => `验证脚本自身报错：${run.label}`)],
      evidence: scriptErrors.map(runEvidence),
      requiresCodeChange: false,
      guidance:
        '验证脚本是 CommonJS 却被当作 ESM 执行（或反之）；把脚本改成工程一致的模块形式（ESM import 或 .cjs）后在同一候选复验，不要求研发改代码。',
    }
  }
  const environment = derivedEnvironmentFailure(blocking, failedRuns)
  if (environment !== null) return environment
  const noExitCode = input.commandRuns.filter(
    (run) => run.exitCode === null && !run.aborted && !run.timedOut,
  )
  const noExit = noExitCodeFailure(blocking, noExitCode, failedRuns)
  if (noExit !== null) return noExit
  return null
}

function failedCommandFailure(
  input: VerificationFailureInput,
  blocking: readonly string[],
): VerificationFailureClassification | null {
  const failedRuns = input.commandRuns.filter(
    (run): run is FailedRun =>
      run.exitCode !== null && run.exitCode !== 0 && run.expectFailure !== true,
  )
  if (failedRuns.length === 0) return null
  if (failedRuns.some((run) => hasAssertionSignature(run.output))) {
    return {
      kind: 'implementation_defect',
      reasons: [...blocking, ...failedRuns.map((run) => `业务断言失败：${run.label}`)],
      evidence: failedRuns.map((run) => `${runEvidence(run)}: ${failureExcerpt(run.output)}`),
      requiresCodeChange: true,
      guidance:
        '失败来自业务断言；附复现步骤、预期、实际、候选身份、关联用例与日志引用，交回研发定向修复。',
    }
  }
  return {
    kind: 'undetermined',
    reasons: [...blocking, ...failedRuns.map((run) => `测试命令非零退出：${run.label}`)],
    evidence: failedRuns.map((run) => `${runEvidence(run)}: ${failureExcerpt(run.output)}`),
    requiresCodeChange: false,
    guidance: '命令失败但没有可识别的业务断言证据；先诊断失败来源，不直接要求研发改代码。',
  }
}

export function classifyVerificationFailure(
  input: VerificationFailureInput,
): VerificationFailureClassification {
  const blocking = unique(input.blocking)
  const failedScenarios = input.failedScenarios ?? []
  const coverageIssues = input.coverageIssues ?? []
  const evidenceIssues = input.evidenceIssues ?? []
  const materialIssues = input.materialIssues ?? []

  const preBusiness = preBusinessFailure(input, blocking)
  if (preBusiness) return preBusiness
  const failedCommand = failedCommandFailure(input, blocking)
  if (failedCommand) return failedCommand

  const missingEvidence = [...materialIssues, ...coverageIssues, ...evidenceIssues]
  if (missingEvidence.length > 0) {
    return {
      kind: 'insufficient_evidence',
      reasons: [...blocking, ...missingEvidence],
      evidence: unique(missingEvidence),
      requiresCodeChange: false,
      guidance:
        '缺少必过场景、可核对证据或测试材料；补齐观测/用例并按复核流程重验，不能凭模型自述放行。',
    }
  }

  if (failedScenarios.length > 0) {
    return {
      kind: 'insufficient_evidence',
      reasons: [...blocking, ...failedScenarios.map((scenario) => `场景未通过：${scenario}`)],
      evidence: failedScenarios,
      requiresCodeChange: false,
      guidance: '报告声明场景失败但没有对应的失败命令证据；先补齐观测，再判断是否为实现缺陷。',
    }
  }

  if (blocking.some((item) => /需求歧义|需求争议|验收标准.*不清|目标冲突|需.*决定/.test(item))) {
    return {
      kind: 'requirement_dispute',
      reasons: blocking,
      evidence: blocking,
      requiresCodeChange: false,
      guidance: '按业务复核与例外决定规则处理；Agent 不得自行改写需求、验收标准或授权。',
    }
  }

  return {
    kind: 'undetermined',
    reasons: blocking,
    evidence: unique(blocking),
    requiresCodeChange: false,
    guidance: '先按现有证据诊断原因；原因明确前不要求研发改代码，也不以重跑直到通过作为放行依据。',
  }
}
