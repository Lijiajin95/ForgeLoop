#!/usr/bin/env node
/**
 * 增量变异门禁：只变异本次改动影响的源码及其直接依赖，受控范围内有效得分必须 >= break。
 *
 * 用法：
 *   node scripts/ts/mutation-incremental.ts                 # git diff BASE 影响的源码
 *   node scripts/ts/mutation-incremental.ts --scope controlled
 *   node scripts/ts/mutation-incremental.ts --base <ref> --scope incremental
 *
 * - 增量范围：git diff BASE 的 src 变更 + 各自直接 import 的本地源码（一跳）；
 *   没有受影响源码时如实记为 NOT_APPLICABLE，不伪造通过。
 * - 受控范围：清单 mutation.controlled_scope（不排除业务源码，不降低 break）。
 * - 等价变异豁免只在清单登记（文件+行+mutator+理由），报告列出存活与豁免清单。
 * - 每次运行把选中文件内容与 base/head 写入 incremental 文件名，避免复用过期结果。
 * - 进程预算：FORGELOOP_MUTATION_TIMEOUT_MINUTES（分钟，默认 60，上限 480）；break 不可调。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { loadContract, PKG, REPORTS, ROOT, run, tail, writeJson } from './reliability-lib.ts'
import { resolveMutationTimeoutMinutes } from './mutation-timeout.ts'
import {
  arrayFieldOf,
  fieldOf,
  numberFieldOf,
  parseJsonRecord,
  recordFieldOf,
  recordOf,
  stringFieldOf,
} from './support/runtime.ts'

// Windows 上 .bin/stryker 是 shell 包装脚本，直接 spawn 会 ENOENT/EINVAL；
// 统一用当前 node 执行 Stryker 的 JS 入口，跨平台一致。
const STRYKER_CLI = [
  join(ROOT, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js'),
  join(PKG, 'node_modules', '@stryker-mutator', 'core', 'bin', 'stryker.js'),
].find((candidate) => existsSync(candidate))
const STRYKER_BIN = process.execPath
if (STRYKER_CLI === undefined) {
  console.error('[mutation-incremental] 找不到 Stryker 可执行文件；不能判定为通过。')
  process.exit(2)
}
const args = process.argv.slice(2)
function argValue(flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}
const scopeArg = argValue('--scope') ?? 'incremental'
const baseArg = argValue('--base') ?? process.env['FORGELOOP_BASE'] ?? ''
const breakValue = Number(process.env['FORGELOOP_MUTATION_BREAK'] ?? '')
const timeoutBudget = resolveMutationTimeoutMinutes(
  process.env['FORGELOOP_MUTATION_TIMEOUT_MINUTES'],
)
if (!timeoutBudget.ok) {
  console.error(`[mutation-incremental] FORGELOOP_MUTATION_TIMEOUT_MINUTES ${timeoutBudget.error}`)
  process.exit(2)
}
const timeoutMs = timeoutBudget.minutes * 60_000

const contract = loadContract()
const breakThreshold = contract.mutation.break
if (breakValue && breakValue !== breakThreshold) {
  console.error(
    `[mutation-incremental] 不允许用环境变量改 break：清单/Stryker 为 ${breakThreshold}，收到 ${breakValue}`,
  )
  process.exit(2)
}

function git(argsList: readonly string[]): string {
  const result = run('git', argsList, { cwd: ROOT, timeoutMs: 30_000 })
  if (!result.ok) throw new Error(`git ${argsList.join(' ')} 失败：${tail(result.stderr)}`)
  return result.stdout.trim()
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  return ''
}

function resolveBase(): string {
  if (baseArg) return git(['rev-parse', baseArg])
  for (const candidate of ['origin/main', 'main', 'HEAD~1']) {
    const result = run('git', ['merge-base', candidate, 'HEAD'], { cwd: ROOT, timeoutMs: 30_000 })
    if (result.ok && result.stdout.trim()) return result.stdout.trim()
  }
  return git(['rev-parse', 'HEAD'])
}

function localImportsOf(file: string): string[] {
  const text = readFileSync(join(ROOT, file), 'utf8')
  const imports = [...text.matchAll(/from\s+['"](\.[^'"]+)['"]/g)].map((match) => match[1] ?? '')
  const targets: string[] = []
  for (const specifier of imports) {
    const base = resolve(ROOT, dirname(file), specifier)
    const candidates = base.endsWith('.js')
      ? [`${base.slice(0, -3)}.ts`]
      : [`${base}.ts`, join(base, 'index.ts')]
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        const repoPath = relative(ROOT, candidate).split('\\').join('/')
        if (repoPath.startsWith('packages/forgeloop/src/')) targets.push(repoPath)
      }
    }
  }
  return targets
}

function incrementalFiles(base: string): string[] {
  const changed = git(['diff', '--name-only', base, '--', 'packages/forgeloop/src'])
    .split('\n')
    .filter(Boolean)
  const untracked = git(['ls-files', '--others', '--exclude-standard', 'packages/forgeloop/src'])
    .split('\n')
    .filter(Boolean)
  const direct = [...new Set([...changed, ...untracked])].filter(
    (file) => file.endsWith('.ts') && existsSync(join(ROOT, file)) && !file.endsWith('.d.ts'),
  )
  const expanded = new Set<string>(direct)
  for (const file of direct) {
    for (const dependency of localImportsOf(file)) expanded.add(dependency)
  }
  return [...expanded].sort()
}

const base = resolveBase()
const head = git(['rev-parse', 'HEAD'])
const filesArg = argValue('--files')
const selected =
  filesArg !== undefined && filesArg !== ''
    ? filesArg
        .split(',')
        .map((file) => file.trim())
        .filter(Boolean)
        .map((file) =>
          file.startsWith('packages/forgeloop/') ? file : `packages/forgeloop/${file}`,
        )
        .sort()
    : scopeArg === 'controlled'
      ? [...contract.mutation.controlled_scope].sort()
      : incrementalFiles(base)

if (scopeArg !== 'controlled' && scopeArg !== 'incremental') {
  console.error(`[mutation-incremental] 未知 scope：${scopeArg}`)
  process.exit(2)
}

if (selected.length === 0) {
  const report = {
    generatedAt: new Date().toISOString(),
    scope: scopeArg,
    base,
    head,
    status: 'NOT_APPLICABLE',
    reason: 'git diff 未影响任何源码，增量变异不适用；全量变异仍由 nightly 分片执行。',
    files: [],
    break: breakThreshold,
  }
  writeJson(join(REPORTS, 'mutation-incremental.json'), report)
  console.log('[mutation-incremental] NOT_APPLICABLE：没有受影响的源码')
  process.exit(0)
}

const mutate = [...selected]
if (args.includes('--list')) {
  console.log(mutate.join('\n'))
  process.exit(0)
}
const digest = createHash('sha256')
  .update(selected.map((file) => readFileSync(join(ROOT, file), 'utf8')).join('\u0000'))
  .update(`\u0000${base}\u0000${head}`)
  .digest('hex')
  .slice(0, 12)
const tag = `${scopeArg}-${digest}`
const reportRelative = `reports/mutation-${tag}.json`
const incrementalRelative = `reports/mutation-incremental-${tag}.json`
const configPath = join(REPORTS, `stryker-${tag}.json`)
mkdirSync(REPORTS, { recursive: true })

const strykerBase = parseJsonRecord(
  readFileSync(join(PKG, 'stryker.config.json'), 'utf8'),
  'stryker 配置',
)
const config = {
  ...strykerBase,
  // 受控范围是 domain/records 的稳定文件，快速测试即可覆盖；全量测试会让 703 个变异
  // 超过 30 分钟 CI 预算，nightly 门禁因此固定用快速配置。
  vitest: {
    configFile:
      scopeArg === 'controlled'
        ? 'packages/forgeloop/vitest.mutation-fast.config.ts'
        : 'packages/forgeloop/vitest.mutation.config.ts',
  },
  mutate,
  incremental: true,
  incrementalFile: incrementalRelative,
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: { fileName: reportRelative },
  // break 保持仓库门槛；分片脚本之外的入口不得下调。
  thresholds: { ...recordFieldOf(strykerBase, 'thresholds'), break: breakThreshold },
}
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8')

console.log(
  `[mutation-incremental] scope=${scopeArg} files=${mutate.length} base=${base.slice(0, 7)} head=${head.slice(0, 7)}`,
)
console.log(`[mutation-incremental] mutate:\n  ${mutate.join('\n  ')}`)

const concurrency = process.env['STRYKER_CONCURRENCY']
const strykerArgs = ['run', configPath]
if (concurrency !== undefined && /^\d+$/.test(concurrency)) {
  strykerArgs.push('--concurrency', concurrency)
}
console.log(
  `[mutation-incremental] timeout=${timeoutBudget.minutes}m concurrency=${concurrency ?? '2'}`,
)
const started = Date.now()
const result = run(STRYKER_BIN, [STRYKER_CLI, ...strykerArgs], { cwd: ROOT, timeoutMs })
const durationMs = Date.now() - started
const reportAbsolute = join(ROOT, reportRelative)
rmSync(configPath, { force: true })

if (!existsSync(reportAbsolute)) {
  const report = {
    generatedAt: new Date().toISOString(),
    scope: scopeArg,
    base,
    head,
    status: 'ERROR',
    reason: 'Stryker 未生成变异报告；不能判定为通过。',
    files: selected,
    break: breakThreshold,
    timeoutMinutes: timeoutBudget.minutes,
    durationMs,
    output: tail(`${result.stdout}\n${result.stderr}`, 30),
  }
  writeJson(join(REPORTS, 'mutation-incremental.json'), report)
  console.error(report.reason)
  console.error(report.output)
  process.exit(2)
}

const raw = parseJsonRecord(readFileSync(reportAbsolute, 'utf8'), '变异报告')
const files = recordOf(fieldOf(raw, 'files'), '变异文件表')
const statuses = new Map<string, number>()
const survivors: Array<{
  file: string
  line: number
  column: number
  mutator: string
  replacement: string
}> = []
let killed = 0
let timeout = 0
let survived = 0
let noCoverage = 0
let excluded = 0
for (const [file, entry] of Object.entries(files)) {
  for (const mutant of arrayFieldOf(entry, 'mutants').map((item) => recordOf(item, '变异体'))) {
    const status = stringFieldOf(mutant, 'status')
    statuses.set(status, (statuses.get(status) ?? 0) + 1)
    if (status === 'Killed') killed += 1
    else if (status === 'Timeout') timeout += 1
    else if (status === 'Survived') survived += 1
    else if (status === 'NoCoverage') noCoverage += 1
    else excluded += 1
    if (status === 'Survived' || status === 'NoCoverage') {
      const location = recordOf(fieldOf(mutant, 'location'), '变异位置')
      const start = recordOf(fieldOf(location, 'start'), '变异起点')
      survivors.push({
        file: file.startsWith('packages/forgeloop/') ? file : `packages/forgeloop/${file}`,
        line: numberFieldOf(start, 'line'),
        column: numberFieldOf(start, 'column'),
        mutator: stringFieldOf(mutant, 'mutatorName'),
        replacement: textOf(fieldOf(mutant, 'replacement')),
      })
    }
  }
}
const denominator = killed + timeout + survived + noCoverage
const score =
  denominator === 0 ? null : Math.round(((killed + timeout) / denominator) * 10_000) / 100
// 等价变异按“文件 + mutator + 被变异源码行原文”匹配：源码行内容不变时，文件里
// 其他位置的增删不会让豁免失效（行号仅作旧契约条目的兜底）。
const sourceLines = new Map<string, string[]>()
const sourceLineOf = (file: string, line: number): string => {
  let lines = sourceLines.get(file)
  if (!lines) {
    const absolute = join(ROOT, file)
    lines = existsSync(absolute) ? readFileSync(absolute, 'utf8').split('\n') : []
    sourceLines.set(file, lines)
  }
  return (lines[line - 1] ?? '').trim()
}
const exemptionFor = (mutant: {
  file: string
  line: number
  mutator: string
}): { reason: string } | undefined => {
  const snippet = sourceLineOf(mutant.file, mutant.line)
  return contract.mutation.equivalent_mutants.find((item) => {
    if (item.file !== mutant.file || item.mutator !== mutant.mutator) return false
    if (typeof item.snippet === 'string' && item.snippet.trim()) {
      return item.snippet.trim() === snippet
    }
    return item.line === mutant.line
  })
}
const exempt = (mutant: { file: string; line: number; mutator: string }): boolean =>
  exemptionFor(mutant) !== undefined
const liveSurvivors = survivors.filter((mutant) => !exempt(mutant))
const exempted = survivors.filter((mutant) => exempt(mutant))
const critical = new Set(contract.mutation.critical_files)
const criticalSurvivors = liveSurvivors.filter((mutant) => critical.has(mutant.file))
const scorePasses = score !== null && score >= breakThreshold
const status =
  scorePasses && criticalSurvivors.length === 0 ? 'PASS' : denominator === 0 ? 'ERROR' : 'FAIL'
const report = {
  generatedAt: new Date().toISOString(),
  scope: scopeArg,
  base,
  head,
  break: breakThreshold,
  status,
  reason:
    status === 'PASS'
      ? '受控范围有效变异得分达到 break，关键不变量无存活变异。'
      : denominator === 0
        ? '没有可计分的变异体；不能判定为通过。'
        : criticalSurvivors.length > 0
          ? `关键不变量存在 ${criticalSurvivors.length} 个存活变异。`
          : `有效变异得分 ${score} < break ${breakThreshold}。`,
  score,
  denominator,
  totals: { killed, timeout, survived, noCoverage, excluded },
  statuses: Object.fromEntries([...statuses.entries()].sort()),
  files: selected,
  timeoutMinutes: timeoutBudget.minutes,
  durationMs,
  criticalSurvivors,
  survivors: liveSurvivors,
  exemptedSurvivors: exempted.map((mutant) => ({
    ...mutant,
    reason: exemptionFor(mutant)?.reason ?? '',
  })),
  output: result.ok ? '' : tail(`${result.stdout}\n${result.stderr}`, 20),
}
writeJson(join(REPORTS, 'mutation-incremental.json'), report)
rmSync(join(ROOT, incrementalRelative), { force: true })

console.log(
  `[mutation-incremental] ${status}：score=${String(score)}% 分母=${denominator} ` +
    `(killed=${killed}, timeout=${timeout}, survived=${survived}, noCoverage=${noCoverage}, excluded=${excluded})；` +
    `存活 ${liveSurvivors.length}，关键存活 ${criticalSurvivors.length}，豁免 ${exempted.length}`,
)
if (status !== 'PASS') {
  for (const mutant of criticalSurvivors) {
    console.error(
      `  关键存活：${mutant.file}:${mutant.line} ${mutant.mutator} -> ${mutant.replacement}`,
    )
  }
  for (const mutant of liveSurvivors.slice(0, 30)) {
    console.error(
      `  存活：${mutant.file}:${mutant.line} ${mutant.mutator} -> ${mutant.replacement}`,
    )
  }
  process.exit(status === 'ERROR' ? 2 : 1)
}
