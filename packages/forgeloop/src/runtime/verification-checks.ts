import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {
  basename,
  isAbsolute,
  join,
  posix,
  relative as relativePath,
  resolve,
  sep,
} from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { bestEffort } from './best-effort.js'
import type { ForgeLoopConfig } from '../config.js'
import {
  verificationArgFilterIssues,
  type VerificationCheckPlan,
  type VerificationCheckRun,
  type VerificationPlan,
} from '../domain/verification.js'
import { RuleViolationError, errorMessage } from '../domain/errors.js'
import { sha256OfText } from '../domain/delivery.js'
import type { runFormalTest } from './formal-test.js'
import {
  VERIFICATION_MATERIAL_DIR,
  businessReviewEvidenceWindow,
  workspaceChanges,
} from './service-helpers.js'
import { git, requireGit } from './workspace.js'
import { executeVerificationControls } from './verification-controls.js'
import {
  parseVerificationControls,
  validateControlPatch,
  type VerificationControlSpec,
} from '../domain/verification-controls.js'

export const VERIFICATION_CHECK_TOOL = 'forgeloop_run_verification_check'
export const VERIFICATION_EVIDENCE_TOOL = 'forgeloop_read_verification_evidence'
export const VERIFICATION_CONTROL_TOOL = 'forgeloop_write_verification_control'
export const VERIFICATION_MATERIAL_TOOL = 'forgeloop_write_verification_material'

export interface VerificationCheckRecord extends VerificationCheckRun {
  readonly logPath: string
  readonly logSha256: string
}

export interface VerificationCheckActivation {
  readonly execution?: 'runtime'
  readonly reqId: string
  readonly candidateSha256: string
  readonly workspace: string
  readonly dir: string
  readonly head: string
  readonly plan: VerificationPlan
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly sessionId?: string
  readonly attemptId?: string
}

export interface VerificationCheckSnapshot {
  readonly rejections?: readonly string[]
  readonly runs: readonly VerificationCheckRecord[]
  readonly integrityIssues: readonly string[]
  readonly startedAt: string
}

export interface VerificationCheckActivationHandle {
  readonly token: string
  release(): void
}

export interface VerificationCheckOutcome {
  readonly ok: boolean
  readonly text: string
  readonly data?: Record<string, unknown>
}

interface ActiveContext {
  readonly rejections: Set<string>
  readonly token: string
  readonly activation: VerificationCheckActivation
  readonly runs: Map<string, VerificationCheckRecord>
  readonly integrityIssues: string[]
  readonly startedAt: string
  readonly reusable: Map<string, { record: VerificationCheckRecord; integrityCount: number }>
  materialsSha256?: string
  frozenDigest?: string
}

export interface VerificationCheckRegistryDeps {
  readonly ctx: NonNullable<Parameters<typeof runFormalTest>[0]['ctx']>
  readonly config: ForgeLoopConfig
  readonly formalTest: typeof runFormalTest
  readonly now: () => string
}

function planChecks(plan: VerificationPlan): VerificationCheckPlan[] {
  return plan.scenarios.flatMap((scenario) => scenario.checks ?? [])
}

function sameArgv(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index])
}

function isFullSuiteCommand(argv: readonly string[], fullSuite: readonly string[]): boolean {
  return fullSuite.length > 0 && sameArgv(argv, fullSuite)
}

export function verificationMaterialsDigest(workspace: string, includeControls = false): string {
  const root = join(workspace, VERIFICATION_MATERIAL_DIR)
  if (!existsSync(root)) return ''
  const entries: string[] = []
  const walk = (dir: string, prefix: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const relative = prefix ? `${prefix}/${item.name}` : item.name
      if (!includeControls && (relative === 'controls' || relative === 'controls.json')) continue
      const path = join(dir, item.name)
      if (item.isDirectory()) {
        walk(path, relative)
        continue
      }
      const digest = item.isSymbolicLink()
        ? `link:${readlinkSync(path)}`
        : createHash('sha256').update(readFileSync(path)).digest('hex')
      entries.push(`${relative}:${digest}`)
    }
  }
  walk(root, '')
  return createHash('sha256').update(entries.join('\n')).digest('hex')
}

function safeMaterialTarget(workspace: string, relative: string): string {
  if (!relative.startsWith('verification/') || relative.includes('..')) {
    throw new RuleViolationError('测试材料路径必须位于 verification/ 下')
  }
  let current = realpathSync(workspace)
  const parts = relative.split('/').filter(Boolean)
  for (const part of parts.slice(0, -1)) {
    current = join(current, part)
    if (existsSync(current)) {
      if (lstatSync(current).isSymbolicLink()) {
        throw new RuleViolationError(`测试材料路径不能经过符号链接：${relative}`)
      }
      continue
    }
    mkdirSync(current)
  }
  const target = join(current, posix.basename(relative))
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
    throw new RuleViolationError(`测试材料文件不能是符号链接：${relative}`)
  }
  const verification = join(realpathSync(workspace), 'verification')
  const parent = realpathSync(current)
  // 用路径关系判断而不是拼 `${dir}/`：Windows 的真实路径用反斜杠，拼正斜杠会误判越界。
  const inside = parent === verification || !relativePath(verification, parent).startsWith('..')
  if (!inside) {
    throw new RuleViolationError(`测试材料路径越出 verification/：${relative}`)
  }
  return target
}

function callerIssue(
  context: ActiveContext,
  caller?: { readonly sessionId?: string; readonly alternateSessionId?: string },
): string | null {
  const expectedSession = context.activation.sessionId
  const provided = [caller?.sessionId, caller?.alternateSessionId].filter(
    (value): value is string => typeof value === 'string' && value !== '',
  )
  if (
    provided.length > 0 &&
    expectedSession !== undefined &&
    expectedSession !== '' &&
    !provided.includes(expectedSession)
  ) {
    return `测试会话不一致：当前上下文属于 ${expectedSession}，调用来自 ${provided[0]}`
  }
  return null
}

function safeLabel(label: string): string {
  const cleaned = label.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40)
  return cleaned || 'check'
}

const SHELL_COMMANDS = new Set(['bash', 'sh', 'zsh', 'dash'])

async function hasNoIgnoredInputs(workspace: string): Promise<boolean> {
  const listed = await git(workspace, [
    'ls-files',
    '--others',
    '--ignored',
    '--directory',
    '--exclude-standard',
    '-z',
  ])
  return listed.code === 0 && listed.stdout.length === 0
}

function missingMaterialPaths(workspace: string, argv: readonly string[]): string[] {
  const missing = new Set<string>()
  const shell = SHELL_COMMANDS.has(basename(argv[0] ?? ''))
  const inspect = (path: string) => {
    const absolute = resolve(workspace, path)
    const relative = relativePath(workspace, absolute).split(sep).join('/')
    if (!relative.startsWith(VERIFICATION_MATERIAL_DIR)) return false
    if (!existsSync(absolute)) missing.add(relative)
    return true
  }
  for (const [index, arg] of argv.entries()) {
    if (shell && argv[index - 1] === '-c') continue
    if (inspect(arg)) continue
    for (const match of arg.matchAll(/[\s'"=](?:\.\/)*verification\/[^\s'"]+/g)) {
      inspect(match[0].slice(1))
    }
  }
  return [...missing]
}

export class VerificationCheckRegistry {
  private readonly reviews = new Map<
    string,
    {
      sessionId: string
      signal: AbortSignal
      runs: ReadonlyMap<string, VerificationCheckRecord>
    }
  >()
  private readonly contexts = new Map<string, ActiveContext>()

  constructor(private readonly deps: VerificationCheckRegistryDeps) {}

  activate(activation: VerificationCheckActivation): VerificationCheckActivationHandle {
    const existing = this.contexts.get(activation.reqId)
    if (existing || this.reviews.has(activation.reqId)) {
      throw new RuleViolationError(
        `需求 ${activation.reqId} 已有进行中的测试执行上下文；不能并发验证同一需求`,
      )
    }
    const token = randomUUID()
    this.contexts.set(activation.reqId, {
      token,
      activation,
      runs: new Map(),
      rejections: new Set(),
      integrityIssues: [],
      reusable: new Map(),
      startedAt: this.deps.now(),
    })
    return {
      token,
      release: () => {
        const current = this.contexts.get(activation.reqId)
        if (current?.token === token) this.contexts.delete(activation.reqId)
      },
    }
  }

  snapshot(reqId: string, token: string): VerificationCheckSnapshot | null {
    const context = this.contexts.get(reqId)
    if (!context || context.token !== token) return null
    return {
      runs: [...context.runs.values()],
      ...(context.rejections.size ? { rejections: [...context.rejections] } : {}),
      integrityIssues: [...context.integrityIssues],
      startedAt: context.startedAt,
    }
  }

  async withReviewEvidence<T>(
    {
      reqId,
      sessionId,
      signal,
      records,
    }: {
      reqId: string
      sessionId: string
      signal: AbortSignal
      records: readonly VerificationCheckRecord[]
    },
    review: () => Promise<T>,
  ): Promise<T> {
    if (this.contexts.has(reqId) || this.reviews.has(reqId))
      throw new RuleViolationError('该需求已有验证或终审上下文')
    this.reviews.set(reqId, {
      sessionId,
      signal,
      runs: new Map(records.map((record) => [record.label, record])),
    })
    try {
      return await review()
    } finally {
      this.reviews.delete(reqId)
    }
  }

  readEvidence(
    reqId: string,
    input: { readonly label: string; readonly offset?: number; readonly limit?: number },
    caller?: { readonly sessionId?: string; readonly alternateSessionId?: string },
  ): VerificationCheckOutcome {
    const active = this.contexts.get(reqId)
    const review = this.reviews.get(reqId)
    const access = active?.activation ?? review
    if (!access || access.signal.aborted) return { ok: false, text: '没有正在进行的验证或终审' }
    if (
      access.sessionId !== undefined &&
      (!access.sessionId || caller?.sessionId !== access.sessionId)
    )
      return { ok: false, text: '测试会话不一致' }
    const record = active ? active.runs.get(input.label) : review?.runs.get(input.label)
    if (record === undefined) {
      return { ok: false, text: `命令 ${input.label} 尚未执行，没有可读取的证据输出。` }
    }
    return this.evidenceSlice(record, input)
  }

  private evidenceSlice(
    record: VerificationCheckRecord,
    input: { label: string; offset?: number; limit?: number },
  ): VerificationCheckOutcome {
    const output = record.output
    const limit = Math.min(Math.max(Math.trunc(input.limit ?? 4000), 1), 8000)
    const offset = Math.min(Math.max(Math.trunc(input.offset ?? 0), 0), output.length)
    const slice = output.slice(offset, offset + limit)
    const nextOffset = offset + slice.length
    const tail =
      nextOffset < output.length ? `还有 ${output.length - nextOffset} 字符可继续读取` : '已到末尾'
    return {
      ok: true,
      text: `命令 ${input.label} 输出片段（offset ${offset}，limit ${limit}，总长 ${output.length}，exitCode ${record.exitCode ?? 'null'}，${tail}）：\n${slice}`,
      data: {
        label: input.label,
        offset,
        limit,
        total: output.length,
        nextOffset,
        exitCode: record.exitCode,
        logPath: record.logPath,
        logSha256: record.logSha256,
      },
    }
  }

  private checkedCommands(context: ActiveContext): VerificationCheckPlan[] {
    const issues = verificationArgFilterIssues(context.activation.plan)
    if (issues.length > 0) throw new RuleViolationError(issues.join('；'))
    const checks = planChecks(context.activation.plan)
    for (const check of checks) {
      if (isFullSuiteCommand(check.argv, this.deps.config.autonomy.commitCheckCommand)) {
        throw new RuleViolationError(`命令 ${check.label} 是提交门全量命令，不能在验证阶段执行`)
      }
      const missing = missingMaterialPaths(context.activation.workspace, check.argv)
      if (missing.length) {
        throw new RuleViolationError(this.missingMaterialOutcome(context, check, missing).text)
      }
    }
    return checks
  }

  private assertFrozenMaterials(context: ActiveContext): void {
    if (context.frozenDigest === undefined) return
    if (this.contexts.get(context.activation.reqId) !== context) {
      throw new RuleViolationError('验证上下文已失效')
    }
    if (verificationMaterialsDigest(context.activation.workspace, true) !== context.frozenDigest) {
      throw new RuleViolationError('验证执行期间测试材料发生变化，已停止后续命令')
    }
  }

  async executePlan(reqId: string, token: string): Promise<void> {
    const context = this.contexts.get(reqId)
    if (!context || context.token !== token || context.activation.execution !== 'runtime') {
      throw new RuleViolationError('验证执行上下文或尝试不匹配')
    }
    if (context.frozenDigest !== undefined) throw new RuleViolationError('本轮验证已开始执行')
    const { workspace, signal } = context.activation
    const checks = this.checkedCommands(context)
    context.frozenDigest = verificationMaterialsDigest(workspace, true)
    await this.checkIntegrity(context)
    for (const check of checks) {
      if (context.integrityIssues.length) break
      const outcome = await this.executePlannedCheck(context, check)
      if (signal.aborted || context.runs.get(check.label)?.aborted === true) break
      if (!outcome.ok) throw new RuleViolationError(outcome.text)
      this.assertFrozenMaterials(context)
    }
  }

  async run(
    reqId: string,
    label: string,
    caller?: { readonly sessionId?: string; readonly alternateSessionId?: string },
  ): Promise<VerificationCheckOutcome> {
    const context = this.contexts.get(reqId)
    if (!context) {
      return {
        ok: false,
        text: `没有正在进行的验证：${reqId}。只有测试会话在研发产物交付后可以执行测试方案中的命令。`,
      }
    }
    if (context.activation.execution === 'runtime') {
      return { ok: false, text: '本轮由运行时按固定方案执行，测试会话不能发起命令。' }
    }
    const identity = callerIssue(context, caller)
    if (identity !== null) {
      context.rejections.add('会话或验证尝试不匹配')
      return { ok: false, text: identity }
    }
    const [scopeIssue] = verificationArgFilterIssues(context.activation.plan)
    if (scopeIssue !== undefined) return { ok: false, text: scopeIssue }
    const check = planChecks(context.activation.plan).find((item) => item.label === label)
    if (!check) {
      context.rejections.add('命令不在方案中')
      return {
        ok: false,
        text: `命令 ${label} 不在当前测试方案中；只能执行方案里已经列出的 label。`,
      }
    }
    if (isFullSuiteCommand(check.argv, this.deps.config.autonomy.commitCheckCommand)) {
      context.rejections.add('提交门命令禁止执行')
      return {
        ok: false,
        text: `命令 ${label} 是提交门全量命令，不能在验证阶段执行；请改用定向验收命令。`,
      }
    }
    return this.executePlannedCheck(context, check)
  }

  private abortedCheckOutcome(
    context: ActiveContext,
    check: VerificationCheckPlan,
  ): VerificationCheckOutcome | null {
    if (!context.activation.signal.aborted) return null
    context.materialsSha256 ??= verificationMaterialsDigest(context.activation.workspace)
    if (context.runs.has(check.label)) {
      return {
        ok: false,
        text: `验证已停止：${check.label} 的既有结果不能再作为新的成功结果返回，也不会启动新进程。`,
        data: { label: check.label, aborted: true },
      }
    }
    const aborted: VerificationCheckRecord = {
      label: check.label,
      argv: check.argv,
      expectFailure: check.expectFailure,
      ...(check.category ? { category: check.category } : {}),
      materialsSha256: context.materialsSha256,
      exitCode: null,
      timedOut: false,
      aborted: true,
      durationMs: 0,
      output: '测试命令未执行：收到停止请求',
      logPath: '',
      logSha256: '',
    }
    context.runs.set(check.label, aborted)
    return this.outcome(aborted, context, false)
  }

  private missingMaterialOutcome(
    context: ActiveContext,
    check: VerificationCheckPlan,
    missing: readonly string[],
  ): VerificationCheckOutcome {
    const materialsSha256 =
      context.materialsSha256 ?? verificationMaterialsDigest(context.activation.workspace)
    const diagnostic =
      JSON.stringify({
        reason: '验证脚本未创建，命令未执行',
        candidateSha256: context.activation.candidateSha256,
        materialsSha256,
        labelSha256: sha256OfText(check.label),
        missingCount: missing.length,
      }) + '\n'
    const logSha256 = sha256OfText(diagnostic)
    const logPath = join(context.activation.dir, 'verification-refused-' + logSha256 + '.log')
    context.rejections.add('验证脚本未创建')
    const text =
      '验证脚本未创建：' + missing.join('、') + '。命令未执行，请先用测试材料工具写入后再执行该命令'
    const data = {
      label: check.label,
      category: check.category,
      materialsSha256,
      executed: false,
      exitCode: null,
    }
    try {
      mkdirSync(context.activation.dir, { recursive: true })
      writeFileSync(logPath, diagnostic, { mode: 0o600 })
    } catch {
      return { ok: false, text: text + '。拒绝记录未能保存', data }
    }
    return { ok: false, text, data: { ...data, logPath, logSha256 } }
  }

  private async executePlannedCheck(
    context: ActiveContext,
    check: VerificationCheckPlan,
  ): Promise<VerificationCheckOutcome> {
    const { label } = check
    const stopped = this.abortedCheckOutcome(context, check)
    if (stopped !== null) return stopped
    const existing = context.runs.get(label)
    if (existing) return this.outcome(existing, context, true)
    context.materialsSha256 ??= verificationMaterialsDigest(context.activation.workspace)
    const reusable = await this.reusableFor(context, check)
    const stoppedAfterReuse = this.abortedCheckOutcome(context, check)
    if (stoppedAfterReuse !== null) return stoppedAfterReuse
    if (reusable !== undefined) {
      const record: VerificationCheckRecord = {
        ...reusable,
        category: check.category ?? 'acceptance',
        label,
        reusedFrom: reusable.label,
        durationMs: 0,
        originalDurationMs: reusable.durationMs,
      }
      context.runs.set(label, record)
      return this.outcome(record, context, false)
    }
    const headBefore = await this.headOf(context)
    const stoppedAfterHead = this.abortedCheckOutcome(context, check)
    if (stoppedAfterHead !== null) return stoppedAfterHead
    if (headBefore !== context.activation.head) {
      context.rejections.add('候选提交变化')
      this.addIntegrityIssue(context, '验证期间候选提交发生变化')
      return {
        ok: false,
        text: '候选提交在验证开始后发生变化；本次命令没有执行，验证将被阻断。',
        data: { label, integrityIssues: [...context.integrityIssues] },
      }
    }
    const missing = missingMaterialPaths(context.activation.workspace, check.argv)
    if (missing.length > 0) return this.missingMaterialOutcome(context, check, missing)
    this.assertFrozenMaterials(context)
    const index = context.runs.size + 1
    const logPath = join(context.activation.dir, `verification-${index}-${safeLabel(label)}.log`)
    let execution: VerificationCheckRun
    try {
      const test = await this.deps.formalTest({
        ctx: this.deps.ctx,
        config: this.deps.config,
        cwd: context.activation.workspace,
        argv: check.argv,
        timeoutMs: context.activation.timeoutMs,
        logPath,
        signal: context.activation.signal,
      })
      const guidance = checkGuidance(check.argv, context.activation.workspace, test.exitCode)
      execution = {
        label,
        argv: check.argv,
        expectFailure: check.expectFailure,
        ...(check.category ? { category: check.category } : {}),
        materialsSha256: context.materialsSha256,
        exitCode: test.exitCode,
        timedOut: test.timedOut,
        aborted: test.aborted,
        durationMs: test.durationMs,
        output: test.output,
        ...(guidance === '' ? {} : { guidance }),
      }
      const record: VerificationCheckRecord = {
        ...execution,
        logPath: test.logPath,
        logSha256: test.logSha256,
      }
      context.runs.set(label, record)
      await this.checkIntegrity(context)
      await this.rememberReusable(context, check, record)
      return this.outcome(record, context, false)
    } catch (error) {
      execution = {
        label,
        argv: check.argv,
        expectFailure: check.expectFailure,
        ...(check.category ? { category: check.category } : {}),
        materialsSha256: context.materialsSha256,
        exitCode: null,
        timedOut: false,
        aborted: false,
        durationMs: 0,
        output: `测试命令执行异常：${errorMessage(error)}`,
      }
      const record: VerificationCheckRecord = {
        ...execution,
        logPath: '',
        logSha256: '',
      }
      context.runs.set(label, record)
      return this.outcome(record, context, false)
    }
  }

  async writeControl(
    reqId: string,
    input: { label: string; patch: string; expectedFailureOutput: string },
    caller?: { readonly sessionId?: string; readonly attemptId?: string },
  ): Promise<VerificationCheckOutcome> {
    const context = this.contexts.get(reqId)
    if (!context) {
      return {
        ok: false,
        text: `没有正在进行的验证：${reqId}。只有测试会话可以为已登记命令写入敏感性对照。`,
      }
    }
    if (context.frozenDigest !== undefined || context.activation.signal.aborted) {
      return { ok: false, text: '测试材料已冻结或验证已停止，不能写入。' }
    }
    const identity = callerIssue(context, caller)
    if (identity !== null) return { ok: false, text: identity }
    const [scopeIssue] = verificationArgFilterIssues(context.activation.plan)
    if (scopeIssue !== undefined) return { ok: false, text: scopeIssue }
    const check = planChecks(context.activation.plan).find((item) => item.label === input.label)
    if (!check) {
      return {
        ok: false,
        text: `命令 ${input.label} 不在当前测试方案中；敏感性对照只能绑定方案里的 label。`,
      }
    }
    if (input.expectedFailureOutput.trim().length < 8) {
      return {
        ok: false,
        text: 'expected_failure_output 至少 8 个字符，必须能核对到目标业务规则。',
      }
    }
    const issues = validateControlPatch(input.patch)
    if (issues.length > 0) return { ok: false, text: issues.join('；') }
    const relative = `verification/controls/${safeLabel(input.label)}.patch`
    const spec: VerificationControlSpec = {
      label: input.label,
      patch: relative,
      expectedFailureOutput: input.expectedFailureOutput.trim(),
      patchSha256: sha256OfText(input.patch.trimEnd()),
    }
    let patchPath = ''
    let controlsPath = ''
    try {
      patchPath = safeMaterialTarget(context.activation.workspace, relative)
      writeFileSync(patchPath, `${input.patch.trimEnd()}\n`, 'utf8')
      controlsPath = safeMaterialTarget(context.activation.workspace, 'verification/controls.json')
      const current = existsSync(controlsPath)
        ? parseVerificationControls(readFileSync(controlsPath, 'utf8'))
        : []
      const next = current.filter((item) => item.label !== input.label)
      next.push(spec)
      writeFileSync(controlsPath, `${JSON.stringify({ controls: next }, null, 2)}\n`, 'utf8')
    } catch (error) {
      return { ok: false, text: `写入敏感性对照失败：${errorMessage(error)}` }
    }
    const selfCheck = await this.runControl(context, check, spec)
    const actual = selfCheck.result
    const detail = actual
      ? `受控副本退出码 ${actual.exitCode === null ? 'null' : actual.exitCode}；输出：\n${actual.output.slice(0, 800)}`
      : '未取得执行结果'
    if (selfCheck.issues.length > 0) {
      bestEffort(() => {
        const remaining = parseVerificationControls(readFileSync(controlsPath, 'utf8')).filter(
          (item) => item.label !== input.label,
        )
        writeFileSync(controlsPath, `${JSON.stringify({ controls: remaining }, null, 2)}\n`, 'utf8')
        rmSync(patchPath, { force: true })
      })
      return {
        ok: false,
        text: `对照自检未通过，已撤销本次对照：${selfCheck.issues.join('；')}。${detail}\n请修正补丁或 expected_failure_output 后重新调用本工具。`,
        data: { label: input.label, issues: selfCheck.issues },
      }
    }
    return {
      ok: true,
      text: `已写入并自检通过敏感性对照 ${relative}；受控副本按预期失败。${detail}`,
      data: { label: input.label, patch: relative },
    }
  }

  writeMaterial(
    reqId: string,
    input: { path: string; content: string },
    caller?: { readonly sessionId?: string; readonly attemptId?: string },
  ): VerificationCheckOutcome {
    const context = this.contexts.get(reqId)
    if (!context) {
      return {
        ok: false,
        text: `没有正在进行的验证：${reqId}。只有测试会话可以写入测试材料。`,
      }
    }
    if (context.frozenDigest !== undefined || context.activation.signal.aborted) {
      return { ok: false, text: '测试材料已冻结或验证已停止，不能写入。' }
    }
    const identity = callerIssue(context, caller)
    if (identity !== null) return { ok: false, text: identity }
    const relative = input.path.trim().replace(/^[/\\]+/, '')
    if (
      !relative.startsWith('verification/') ||
      relative.includes('..') ||
      relative.startsWith('verification/controls')
    ) {
      return {
        ok: false,
        text: '测试材料只能写到 verification/ 下，且不能覆盖 controls/；对照补丁请用敏感性对照工具。',
      }
    }
    try {
      const target = safeMaterialTarget(context.activation.workspace, relative)
      writeFileSync(target, input.content, 'utf8')
      delete context.materialsSha256
      context.reusable.clear()
      return { ok: true, text: `已写入测试材料 ${relative}。`, data: { path: relative } }
    } catch (error) {
      return { ok: false, text: `写入测试材料失败：${errorMessage(error)}` }
    }
  }

  private async runControl(
    context: ActiveContext,
    check: VerificationCheckPlan,
    spec: VerificationControlSpec,
  ): Promise<{
    issues: string[]
    result: Awaited<ReturnType<typeof executeVerificationControls>>['results'][number] | undefined
  }> {
    const outcome = await executeVerificationControls({
      workspace: context.activation.workspace,
      dir: context.activation.dir,
      commands: [{ label: check.label, argv: check.argv }],
      controls: [spec],
      dependencyRoot: context.activation.workspace,
      run: async ({ argv, cwd, logPath }) => {
        const test = await this.deps.formalTest({
          ctx: this.deps.ctx,
          config: this.deps.config,
          cwd,
          argv,
          timeoutMs: context.activation.timeoutMs,
          logPath,
          signal: context.activation.signal,
        })
        return {
          exitCode: test.exitCode,
          timedOut: test.timedOut,
          aborted: test.aborted,
          durationMs: test.durationMs,
          output: test.output,
          logPath: test.logPath,
          logSha256: test.logSha256,
        }
      },
    })
    return { issues: outcome.issues, result: outcome.results[0] }
  }

  async executeControls(
    reqId: string,
    token: string,
    input: {
      readonly commands: readonly { label: string; argv: readonly string[] }[]
      readonly controls: readonly VerificationControlSpec[]
      readonly caller?: { readonly sessionId?: string; readonly attemptId?: string }
    },
  ): Promise<Awaited<ReturnType<typeof executeVerificationControls>> | null> {
    const context = this.contexts.get(reqId)
    if (!context || context.token !== token) return null
    const identity = callerIssue(context, input.caller)
    if (identity !== null) {
      return {
        results: [],
        issues: [identity],
      }
    }
    if (
      context.activation.signal.aborted ||
      [...context.runs.values()].some((run) => run.aborted)
    ) {
      return { results: [], issues: ['独立测试命令被停止'] }
    }
    this.assertFrozenMaterials(context)
    const current = verificationMaterialsDigest(context.activation.workspace)
    const recorded = context.materialsSha256
    if (recorded !== undefined && recorded !== '' && current !== recorded) {
      return {
        results: [],
        issues: ['测试材料在正向执行后发生变化；正向与对照必须使用同一版材料'],
      }
    }
    if (context.integrityIssues.length > 0)
      return { results: [], issues: [...context.integrityIssues] }
    const swapped = input.controls.filter((control) => {
      const expected = control.patchSha256
      if (expected === undefined || expected === '') return false
      const path = join(context.activation.workspace, control.patch)
      return !existsSync(path) || sha256OfText(readFileSync(path, 'utf8').trimEnd()) !== expected
    })
    if (swapped.length > 0) {
      return {
        results: [],
        issues: swapped.map((control) => `敏感性对照补丁在登记后发生变化：${control.label}`),
      }
    }
    return executeVerificationControls({
      workspace: context.activation.workspace,
      dir: context.activation.dir,
      commands: input.commands,
      controls: input.controls,
      dependencyRoot: context.activation.workspace,
      run: async ({ argv, cwd, logPath }) => {
        const test = await this.deps.formalTest({
          ctx: this.deps.ctx,
          config: this.deps.config,
          cwd,
          argv,
          timeoutMs: context.activation.timeoutMs,
          logPath,
          signal: context.activation.signal,
        })
        return {
          exitCode: test.exitCode,
          timedOut: test.timedOut,
          aborted: test.aborted,
          durationMs: test.durationMs,
          output: test.output,
          logPath: test.logPath,
          logSha256: test.logSha256,
        }
      },
    })
  }

  private async headOf(context: ActiveContext): Promise<string | null> {
    try {
      return await requireGit(context.activation.workspace, ['rev-parse', 'HEAD'])
    } catch {
      this.addIntegrityIssue(context, '无法读取候选提交；测试工作区可能已损坏')
      return null
    }
  }

  private async rememberReusable(
    context: ActiveContext,
    check: VerificationCheckPlan,
    record: VerificationCheckRecord,
  ): Promise<void> {
    if (check.expectFailure) return
    if (record.exitCode !== 0 || record.timedOut || record.aborted) return
    if (context.integrityIssues.length > 0) return
    try {
      if (!(await hasNoIgnoredInputs(context.activation.workspace))) return
    } catch {
      return
    }
    context.reusable.set(JSON.stringify(check.argv), {
      record,
      integrityCount: context.integrityIssues.length,
    })
  }

  private async reusableFor(
    context: ActiveContext,
    check: VerificationCheckPlan,
  ): Promise<VerificationCheckRecord | undefined> {
    if (check.expectFailure) return undefined
    if (context.frozenDigest !== undefined) {
      const failed = [...context.runs.values()].find(
        (run) =>
          run.expectFailure !== true &&
          (run.exitCode !== 0 || run.timedOut) &&
          sameArgv(run.argv, check.argv),
      )
      if (failed) return failed
    }
    const entry = context.reusable.get(JSON.stringify(check.argv))
    if (entry === undefined) return undefined
    const materials = verificationMaterialsDigest(context.activation.workspace)
    if (materials !== context.materialsSha256) {
      context.materialsSha256 = materials
      context.reusable.clear()
      return undefined
    }
    if (entry.record.materialsSha256 !== materials) return undefined
    await this.checkIntegrity(context)
    if (context.integrityIssues.length !== entry.integrityCount) return undefined
    try {
      if (!(await hasNoIgnoredInputs(context.activation.workspace))) return undefined
    } catch {
      return undefined
    }
    return entry.record
  }

  private async checkIntegrity(context: ActiveContext): Promise<void> {
    const head = await this.headOf(context)
    if (head !== null && head !== context.activation.head) {
      this.addIntegrityIssue(context, '验证期间候选提交发生变化')
    }
    try {
      const outside = (await workspaceChanges(context.activation.workspace)).filter(
        (path) => !path.startsWith(VERIFICATION_MATERIAL_DIR),
      )
      if (outside.length > 0) {
        this.addIntegrityIssue(context, `测试命令修改了固定候选：${outside.join('、')}`)
      }
    } catch (error) {
      this.addIntegrityIssue(context, `无法核对候选完整性：${errorMessage(error)}`)
    }
  }

  private addIntegrityIssue(context: ActiveContext, issue: string): void {
    if (!context.integrityIssues.includes(issue)) context.integrityIssues.push(issue)
  }

  private outcome(
    record: VerificationCheckRecord,
    context: ActiveContext,
    repeated: boolean,
  ): VerificationCheckOutcome {
    const status = record.aborted
      ? '已中止'
      : record.timedOut
        ? '超时'
        : record.exitCode === null
          ? '没有退出码'
          : `退出码 ${record.exitCode}`
    const prefix = repeated
      ? '该命令已在本候选上执行过，返回上一次的真实结果。'
      : record.reusedFrom !== undefined
        ? `相同命令已在本尝试执行过；复用 ${record.reusedFrom} 的原始结果，未重复启动进程。`
        : '命令已执行。'
    const issues =
      context.integrityIssues.length > 0
        ? `\n候选完整性告警：${context.integrityIssues.join('；')}`
        : ''
    return {
      ok: true,
      text: `${prefix}${record.label}：${status}\nargv: ${JSON.stringify(record.argv)}\n日志：${record.logPath || '（无）'}\n输出（开头与末尾，中间可能省略）：\n${businessReviewEvidenceWindow(record.output) || '（无输出）'}${issues}`,
      data: {
        label: record.label,
        argv: record.argv,
        exitCode: record.exitCode,
        timedOut: record.timedOut,
        aborted: record.aborted,
        durationMs: record.durationMs,
        logPath: record.logPath,
        logSha256: record.logSha256,
        ...(record.reusedFrom === undefined ? {} : { reusedFrom: record.reusedFrom }),
        integrityIssues: [...context.integrityIssues],
      },
    }
  }
}

export function checkGuidance(
  argv: readonly string[],
  workspace: string,
  exitCode: number | null,
): string {
  if (exitCode === null || exitCode === 0 || argv[0] !== 'node') return ''
  const script = argv[1] ?? ''
  if (script === '-e' || script === '--eval') return boundedScript(argv[2] ?? '')
  if (!script.endsWith('.mjs') && !script.endsWith('.js')) return ''
  const path = isAbsolute(script) ? script : join(workspace, script)
  if (!path.startsWith(workspace)) return ''
  try {
    return boundedScript(readFileSync(path, 'utf8'))
  } catch {
    return ''
  }
}

function boundedScript(source: string): string {
  const text = source.trim()
  if (text.length <= 2400) return text
  return `${text.slice(0, 800)}…${text.slice(-1400)}`
}
