#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './platform.ts'
import { errorOf, isRecord } from './support/runtime.ts'

export type CheckState = 'pass' | 'fail' | 'pending' | 'unavailable'

export interface CheckRun {
  readonly name: string
  readonly status: string
  readonly conclusion: string | null
}

export interface CheckEvaluation {
  readonly state: CheckState
  readonly required: readonly string[]
  readonly checks: readonly CheckRun[]
  readonly failed: readonly string[]
  readonly pending: readonly string[]
}

export interface WorkflowRun {
  readonly id: number
  readonly runAttempt: number
  readonly status: string
  readonly conclusion: string | null
  readonly headSha: string
  readonly headBranch: string
  readonly event: string
  readonly path: string
  readonly name: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly runStartedAt: string
}

export interface WorkflowAttempt {
  readonly attempt: number
  readonly status: string
  readonly conclusion: string | null
}

export interface WorkflowRunTarget {
  readonly sha: string
  readonly branch: string
  readonly event: string
  readonly workflow: string
}

export interface RunEvaluation extends CheckEvaluation {
  readonly run: WorkflowRun
  readonly attempt: number
  readonly previousAttempts: readonly WorkflowAttempt[]
}

const ROOT = resolve(import.meta.dirname, '../..')
const DEFAULT_REQUIRED = 'quality,security'
const DEFAULT_WORKFLOW = '.github/workflows/quality.yml'
const SHA_PATTERN = /^[0-9a-f]{40}$/iu
const USAGE = `用法：node scripts/ts/ci-gate.ts [--sha <sha>] [--branch <branch>] [--run <run-id>] [--event <event>] [--workflow <file>] [--repo <owner/name>] [--require quality,security] [--wait <seconds>] [--poll <seconds>] [--json]

默认按 main 分支 push 的 quality.yml 运行绑定；候选分支可用 --branch/--event 或 --run 明确绑定。
退出码：0=目标运行与必需 check 全部 success；1=存在失败；2=gh 不可用、运行不匹配或无法解析；3=待定或必需 check 缺失（给了 --wait 会轮询到超时）。`

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

export function normalizeWorkflowPath(value: string): string {
  const trimmed = value.trim()
  if (trimmed === '') return DEFAULT_WORKFLOW
  if (trimmed.startsWith('.github/workflows/')) return trimmed
  if (trimmed.includes('/')) return trimmed
  return `.github/workflows/${trimmed}`
}

export function parseWorkflowRun(value: unknown): WorkflowRun {
  if (!isRecord(value)) throw new Error('workflow run 不是对象')
  const id = positiveInteger(value['id'])
  const headSha = textOf(value['head_sha'])
  const headBranch = textOf(value['head_branch'])
  const event = textOf(value['event'])
  const path = textOf(value['path'])
  const name = textOf(value['name'])
  if (id === null) throw new Error('workflow run 缺少有效 id')
  if (!SHA_PATTERN.test(headSha)) throw new Error(`workflow run ${id} 缺少完整 head_sha`)
  if (headBranch === '') throw new Error(`workflow run ${id} 缺少 head_branch`)
  if (event === '') throw new Error(`workflow run ${id} 缺少 event`)
  if (path === '') throw new Error(`workflow run ${id} 缺少 path`)
  if (name === '') throw new Error(`workflow run ${id} 缺少 name`)
  const rawAttempt = value['run_attempt']
  const runAttempt =
    typeof rawAttempt === 'number' && Number.isInteger(rawAttempt) && rawAttempt > 0
      ? rawAttempt
      : 1
  return {
    id,
    runAttempt,
    status: textOf(value['status']) || 'queued',
    conclusion: textOrNull(value['conclusion']),
    headSha,
    headBranch,
    event,
    path,
    name,
    createdAt: textOf(value['created_at']),
    updatedAt: textOf(value['updated_at']),
    runStartedAt: textOf(value['run_started_at']),
  }
}

export function parseWorkflowRuns(value: unknown): readonly WorkflowRun[] {
  if (!isRecord(value)) return []
  const raw = value['workflow_runs']
  if (!isUnknownArray(raw)) return []
  const runs: WorkflowRun[] = []
  for (const item of raw) {
    try {
      runs.push(parseWorkflowRun(item))
    } catch {
      continue
    }
  }
  return runs
}

export function parseWorkflowJobs(value: unknown): readonly CheckRun[] {
  if (!isRecord(value)) return []
  const raw = value['jobs']
  if (!isUnknownArray(raw)) return []
  const jobs: CheckRun[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const name = item['name']
    if (typeof name !== 'string' || name === '') continue
    jobs.push({
      name,
      status: typeof item['status'] === 'string' ? item['status'] : 'queued',
      conclusion: typeof item['conclusion'] === 'string' ? item['conclusion'] : null,
    })
  }
  return jobs
}

export function parseWorkflowAttempt(value: unknown): WorkflowAttempt {
  if (!isRecord(value)) throw new Error('workflow attempt 不是对象')
  const attempt = positiveInteger(value['run_attempt'])
  if (attempt === null) throw new Error('workflow attempt 缺少有效 run_attempt')
  return {
    attempt,
    status: textOf(value['status']) || 'queued',
    conclusion: textOrNull(value['conclusion']),
  }
}

export function selectWorkflowRun(
  runs: readonly WorkflowRun[],
  target: WorkflowRunTarget,
): WorkflowRun | null {
  const workflow = normalizeWorkflowPath(target.workflow)
  const matches = runs.filter(
    (run) =>
      run.headSha === target.sha &&
      run.headBranch === target.branch &&
      run.event === target.event &&
      run.path === workflow,
  )
  matches.sort((left, right) => {
    const byTime = right.createdAt.localeCompare(left.createdAt)
    return byTime !== 0 ? byTime : right.id - left.id
  })
  return matches[0] ?? null
}

export function evaluateChecks(input: {
  readonly required: readonly string[]
  readonly checks: readonly CheckRun[] | null
}): CheckEvaluation {
  if (input.checks === null) {
    return {
      state: 'unavailable',
      required: input.required,
      checks: [],
      failed: [],
      pending: [],
    }
  }
  const failed: string[] = []
  const pending: string[] = []
  for (const name of input.required) {
    const matches = input.checks.filter((check) => check.name === name)
    if (matches.length === 0) {
      pending.push(name)
      continue
    }
    if (matches.some((check) => check.status === 'completed' && check.conclusion !== 'success')) {
      failed.push(name)
    } else if (matches.some((check) => check.status !== 'completed')) {
      pending.push(name)
    }
  }
  const state: CheckState = failed.length > 0 ? 'fail' : pending.length > 0 ? 'pending' : 'pass'
  return { state, required: input.required, checks: input.checks, failed, pending }
}

export function evaluateRun(input: {
  readonly required: readonly string[]
  readonly run: WorkflowRun
  readonly jobs: readonly CheckRun[]
  readonly previousAttempts?: readonly WorkflowAttempt[]
}): RunEvaluation {
  const jobsVerdict = evaluateChecks({ required: input.required, checks: input.jobs })
  let failed = [...jobsVerdict.failed]
  let pending = [...jobsVerdict.pending]
  let state: CheckState = jobsVerdict.state
  if (input.run.status !== 'completed') {
    if (failed.length > 0) {
      state = 'fail'
    } else {
      state = 'pending'
      if (pending.length === 0) pending = [...input.required]
    }
  } else if (input.run.conclusion !== 'success') {
    state = 'fail'
    if (failed.length === 0) failed = [...input.required]
  }
  return {
    state,
    required: input.required,
    checks: input.jobs,
    failed,
    pending,
    run: input.run,
    attempt: input.run.runAttempt,
    previousAttempts: input.previousAttempts ?? [],
  }
}

export function remoteRepo(remote: string): string | null {
  const trimmed = remote.trim().replace(/\/+$/, '')
  const ssh = /^[^@\s]+@[^:\s]+:(.+)$/.exec(trimmed)
  const url = /^(?:https?|ssh):\/\/(?:[^/]+)\/(.+)$/.exec(trimmed)
  const raw = ssh === null ? (url === null ? null : url[1]) : ssh[1]
  if (raw === undefined || raw === null) return null
  const path = raw.replace(/\.git$/, '').replace(/^\/+/, '')
  return /^[\w.-]+\/[\w.-]+$/.test(path) ? path : null
}

interface CommandResult {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
  readonly code: number | null
  readonly spawnError: string
}

function runProcess(target: string, args: readonly string[], timeoutMs = 120_000): CommandResult {
  const command = launch(target, args)
  const result = spawnSync(command.file, [...command.args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    ...(command.spawnOptions ?? {}),
  })
  return {
    ok: result.status === 0 && result.error === undefined,
    stdout: result.stdout,
    stderr: result.stderr,
    code: result.status,
    spawnError: result.error === undefined ? '' : result.error.message,
  }
}

function detailOf(result: CommandResult): string {
  const stderr = result.stderr.trim()
  if (stderr !== '') return stderr.split('\n').slice(0, 3).join(' ')
  if (result.spawnError !== '') return result.spawnError
  return `退出码 ${String(result.code)}`
}

export function transientReadFailure(detail: string): boolean {
  if (
    /HTTP 4\d\d\b|permission denied|authentication failed|host key verification failed|certificate (?:problem|verify failed)/iu.test(
      detail,
    )
  )
    return false
  return /\b(?:EOF|ECONNRESET|ETIMEDOUT|SSL_ERROR_SYSCALL)\b|connection reset by peer|connection closed by \S+ port \d+\b|TLS handshake timeout|HTTP 50[234]\b|error connecting to api\.github\.com\b/iu.test(
    detail,
  )
}

function readGithub(path: string): string {
  for (let attempt = 1; ; attempt++) {
    const result = runProcess('gh', ['api', path], 30000)
    if (result.ok) return result.stdout
    const detail = detailOf(result)
    if (attempt >= 3 || !transientReadFailure(detail))
      throw new Error(`gh api ${path} 失败：${detail}`)
    sleep(500 * attempt)
  }
}

export function ghApi(path: string): unknown {
  const raw = readGithub(path)
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed
  } catch {
    throw new Error(`gh api ${path} 输出不是合法 JSON`)
  }
}

export function readOriginRepo(): string | null {
  const result = runProcess('git', ['remote', 'get-url', 'origin'])
  return result.ok ? remoteRepo(result.stdout) : null
}

/**
 * 把本地引用解析成完整提交 SHA；解析不了返回 null。
 * 不能把 `HEAD`、分支名或短 SHA 直接交给 GitHub API：远端会按自己的解释解析，
 * 可能拿另一个提交的 check 结果冒充本地提交。
 */
export function commitShaOf(ref: string): string | null {
  const result = runProcess('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  if (!result.ok) return null
  const sha = result.stdout.trim()
  return SHA_PATTERN.test(sha) ? sha : null
}

function readGitHead(): string {
  const head = commitShaOf('HEAD')
  if (head === null) throw new Error('无法读取当前提交')
  return head
}

export function readRemoteBranchSha(repo: string, branch: string): string {
  const path = branch.split('/').map(encodeURIComponent).join('/')
  const response = ghApi(`repos/${repo}/git/ref/heads/${path}`)
  const object =
    isRecord(response) && response['ref'] === 'refs/heads/' + branch
      ? response['object']
      : undefined
  const sha = isRecord(object) && object['type'] === 'commit' ? object['sha'] : undefined
  if (typeof sha !== 'string' || !SHA_PATTERN.test(sha)) {
    throw new Error(`无法解析远端分支 ${branch} 的完整提交 SHA`)
  }
  return sha
}

export function readRuns(
  repo: string,
  sha: string,
  branch: string,
  event: string,
): readonly WorkflowRun[] {
  const query = new URLSearchParams({
    head_sha: sha,
    branch,
    event,
    per_page: '100',
  })
  const result = ghApi(`repos/${repo}/actions/runs?${query.toString()}`)
  const runs = parseWorkflowRuns(result)
  if (
    !isRecord(result) ||
    !Array.isArray(result['workflow_runs']) ||
    result['workflow_runs'].length !== runs.length ||
    runs.length === 100
  ) {
    throw new Error('工作流清单不完整，无法确认最新运行')
  }
  return runs
}

export function readRun(repo: string, runId: number): WorkflowRun {
  return parseWorkflowRun(ghApi(`repos/${repo}/actions/runs/${String(runId)}`))
}

export function readJobs(repo: string, runId: number, attempt: number): readonly CheckRun[] {
  return parseWorkflowJobs(
    ghApi(
      `repos/${repo}/actions/runs/${String(runId)}/attempts/${String(attempt)}/jobs?per_page=100`,
    ),
  )
}

function readAttempt(repo: string, runId: number, attempt: number): WorkflowAttempt {
  const parsed = parseWorkflowAttempt(
    ghApi(`repos/${repo}/actions/runs/${String(runId)}/attempts/${String(attempt)}`),
  )
  if (parsed.attempt !== attempt) {
    throw new Error(`尝试 ${attempt} 的响应 run_attempt=${String(parsed.attempt)}`)
  }
  return parsed
}

function readPreviousAttempts(repo: string, run: WorkflowRun): readonly WorkflowAttempt[] {
  const attempts: WorkflowAttempt[] = []
  for (let attempt = 1; attempt < run.runAttempt; attempt += 1) {
    attempts.push(readAttempt(repo, run.id, attempt))
  }
  return attempts
}

function assertRunMatches(run: WorkflowRun, target: WorkflowRunTarget): void {
  if (run.headSha !== target.sha) {
    throw new Error(`运行 ${run.id} 的 head_sha=${run.headSha}，不是目标 ${target.sha}`)
  }
  if (run.headBranch !== target.branch) {
    throw new Error(`运行 ${run.id} 的分支=${run.headBranch}，不是目标 ${target.branch}`)
  }
  if (run.event !== target.event) {
    throw new Error(`运行 ${run.id} 的事件=${run.event}，不是目标 ${target.event}`)
  }
  if (run.path !== target.workflow) {
    throw new Error(`运行 ${run.id} 的工作流=${run.path}，不是目标 ${target.workflow}`)
  }
}

function resolveTarget(options: GateOptions, repo: string): WorkflowRunTarget {
  if (options.runId !== null) {
    const run = readRun(repo, options.runId)
    const branch = options.branch ?? run.headBranch
    const event = options.event ?? run.event
    const workflow = normalizeWorkflowPath(options.workflow)
    const sha = options.sha !== null ? commitShaOf(options.sha) : run.headSha
    if (sha === null) throw new Error(`无法在本地解析提交 ${String(options.sha)}`)
    const remote = readRemoteBranchSha(repo, branch)
    if (remote !== sha) {
      throw new Error(`分支 ${branch} 当前为 ${remote}，不是目标提交 ${sha}`)
    }
    const target: WorkflowRunTarget = { sha, branch, event, workflow }
    assertRunMatches(run, target)
    return target
  }
  const branch = options.branch ?? 'main'
  const event = options.event ?? (branch === 'main' ? 'push' : 'workflow_dispatch')
  const workflow = normalizeWorkflowPath(options.workflow)
  let sha: string
  if (options.sha !== null) {
    const resolved = commitShaOf(options.sha)
    if (resolved === null) {
      throw new Error(`无法在本地解析提交 ${options.sha}；--sha 必须是可验证的本地提交`)
    }
    sha = resolved
  } else if (options.branch !== null) {
    sha = readRemoteBranchSha(repo, branch)
  } else {
    sha = readGitHead()
  }
  const remote = readRemoteBranchSha(repo, branch)
  if (remote !== sha) {
    throw new Error(`分支 ${branch} 当前为 ${remote}，不是目标提交 ${sha}`)
  }
  return { sha, branch, event, workflow }
}

function sleep(milliseconds: number): void {
  const cell = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(cell, 0, 0, milliseconds)
}

interface GateOptions {
  readonly sha: string | null
  readonly branch: string | null
  readonly runId: number | null
  readonly event: string | null
  readonly workflow: string
  readonly repo: string | null
  readonly required: readonly string[]
  readonly waitSeconds: number
  readonly pollSeconds: number
  readonly json: boolean
}

interface GateOutcome {
  readonly sha: string
  readonly repo: string
  readonly required: readonly string[]
  readonly checks: readonly CheckRun[]
  readonly state: CheckState
  readonly failed: readonly string[]
  readonly pending: readonly string[]
  readonly message: string
  readonly run: WorkflowRun | null
  readonly attempt: number | null
  readonly previousAttempts: readonly WorkflowAttempt[]
}

function emptyOutcome(input: {
  readonly target: WorkflowRunTarget
  readonly repo: string
  readonly options: GateOptions
  readonly state: CheckState
  readonly message: string
}): GateOutcome {
  const { target, repo, options, state, message } = input
  return {
    sha: target.sha,
    repo,
    required: options.required,
    checks: [],
    state,
    failed: [],
    pending: state === 'pending' ? [...options.required] : [],
    message,
    run: null,
    attempt: null,
    previousAttempts: [],
  }
}

function outcomeOf(
  verdict: RunEvaluation,
  target: WorkflowRunTarget,
  repo: string,
  options: GateOptions,
): GateOutcome {
  return {
    sha: target.sha,
    repo,
    required: options.required,
    checks: verdict.checks,
    state: verdict.state,
    failed: verdict.failed,
    pending: verdict.pending,
    message: '',
    run: verdict.run,
    attempt: verdict.attempt,
    previousAttempts: verdict.previousAttempts,
  }
}

function emit(outcome: GateOutcome, json: boolean): number {
  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          sha: outcome.sha,
          repo: outcome.repo,
          required: outcome.required,
          checks: outcome.checks,
          state: outcome.state,
          failed: outcome.failed,
          pending: outcome.pending,
          message: outcome.message,
          run:
            outcome.run === null
              ? null
              : {
                  id: outcome.run.id,
                  attempt: outcome.attempt,
                  headSha: outcome.run.headSha,
                  branch: outcome.run.headBranch,
                  event: outcome.run.event,
                  workflow: outcome.run.path,
                  name: outcome.run.name,
                  status: outcome.run.status,
                  conclusion: outcome.run.conclusion,
                  previousAttempts: outcome.previousAttempts,
                },
        },
        null,
        2,
      )}\n`,
    )
  } else {
    writeHuman(outcome)
  }
  switch (outcome.state) {
    case 'pass':
      return 0
    case 'fail':
      return 1
    case 'pending':
      return 3
    case 'unavailable':
      return 2
  }
}

function runLabel(outcome: GateOutcome): string {
  if (outcome.run === null) {
    return outcome.message === '' ? '' : `（${outcome.message}）`
  }
  const history =
    outcome.previousAttempts.length === 0
      ? ''
      : `，此前尝试 ${outcome.previousAttempts
          .map(
            (attempt) =>
              `attempt ${String(attempt.attempt)} ${attempt.conclusion ?? attempt.status}`,
          )
          .join('、')}`
  return `，run ${String(outcome.run.id)} attempt ${String(outcome.attempt ?? outcome.run.runAttempt)}（${outcome.run.headBranch} ${outcome.run.event} ${outcome.run.path}${history}）`
}

function writeHuman(outcome: GateOutcome): void {
  const head = `${outcome.repo}@${outcome.sha.slice(0, 12)}`
  const required = outcome.required.join('、')
  const label = runLabel(outcome)
  if (outcome.state === 'pass') {
    process.stdout.write(`[ci-gate] PASS：${head}${label} 必需 check 全部 success（${required}）\n`)
    return
  }
  if (outcome.state === 'fail') {
    process.stderr.write(
      `[ci-gate] FAIL：${head}${label} 失败 check：${outcome.failed.join('、')}${
        outcome.pending.length === 0 ? '' : `；未完成：${outcome.pending.join('、')}`
      }\n`,
    )
    return
  }
  if (outcome.state === 'pending') {
    process.stderr.write(
      `[ci-gate] PENDING：${head}${label} 未完成或缺失 check：${outcome.pending.join('、')}；可加 --wait <秒> 轮询\n`,
    )
    return
  }
  process.stderr.write(
    `[ci-gate] UNAVAILABLE：${head} 无法读取或绑定门禁状态：${outcome.message}（按未通过处理）\n`,
  )
}

function assertStillCurrent(repo: string, target: WorkflowRunTarget, outcome: GateOutcome): void {
  const latest = selectWorkflowRun(readRuns(repo, target.sha, target.branch, target.event), target)
  if (
    !latest ||
    latest.id !== outcome.run?.id ||
    latest.runAttempt !== outcome.attempt ||
    latest.status !== 'completed' ||
    latest.conclusion !== 'success' ||
    readRemoteBranchSha(repo, target.branch) !== target.sha
  )
    throw new Error('分支、最新运行或尝试发生变化，请重新核对门禁')
}

function poll(options: GateOptions, repo: string, target: WorkflowRunTarget): GateOutcome {
  const deadline = Date.now() + options.waitSeconds * 1000
  for (;;) {
    let outcome: GateOutcome
    try {
      const run =
        options.runId !== null
          ? readRun(repo, options.runId)
          : selectWorkflowRun(readRuns(repo, target.sha, target.branch, target.event), target)
      if (run === null) {
        outcome = emptyOutcome({
          target,
          repo,
          options,
          state: 'pending',
          message: `未找到 ${target.branch} ${target.event} ${target.workflow} 的匹配运行`,
        })
      } else {
        assertRunMatches(run, target)
        const jobs = readJobs(repo, run.id, run.runAttempt)
        const previousAttempts = run.runAttempt > 1 ? readPreviousAttempts(repo, run) : []
        const verdict = evaluateRun({
          required: options.required,
          run,
          jobs,
          previousAttempts,
        })
        outcome = outcomeOf(verdict, target, repo, options)
      }
    } catch (error) {
      return emptyOutcome({
        target,
        repo,
        options,
        state: 'unavailable',
        message: errorOf(error).message,
      })
    }
    const expired = Date.now() >= deadline
    if (outcome.state === 'pass') assertStillCurrent(repo, target, outcome)
    if (outcome.state !== 'pending' || expired) return outcome
    const remaining = Math.max(0, deadline - Date.now())
    sleep(Math.min(options.pollSeconds * 1000, remaining))
  }
}

function runGate(options: GateOptions): number {
  const repo = options.repo === null ? readOriginRepo() : options.repo
  if (repo === null) {
    throw new Error('无法从 origin 解析 GitHub 仓库，请用 --repo <owner/name> 指定')
  }
  const target = resolveTarget(options, repo)
  return emit(poll(options, repo, target), options.json)
}

function positiveNumber(raw: string, flag: string, allowZero: boolean): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new Error(`${flag} 需要${allowZero ? '非负' : '正'}数字，收到：${raw}`)
  }
  return value
}

function positiveIntegerArgument(raw: string, flag: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${flag} 需要正整数，收到：${raw}`)
  }
  return value
}

function parseRequired(raw: string): readonly string[] {
  const required = raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
  if (required.length === 0) throw new Error('--require 至少要有一个 check 名称')
  return required
}

type ParsedArguments =
  { readonly help: true } | { readonly help: false; readonly options: GateOptions }

function valueAt(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith('-')) throw new Error(`${flag} 缺少参数值`)
  return value
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  let sha: string | null = null
  let branch: string | null = null
  let runId: number | null = null
  let event: string | null = null
  let workflow = DEFAULT_WORKFLOW
  let repo: string | null = null
  let required: readonly string[] = parseRequired(DEFAULT_REQUIRED)
  let waitSeconds = 0
  let pollSeconds = 15
  let json = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    switch (arg) {
      case '--help':
      case '-h':
        return { help: true }
      case '--sha':
        sha = valueAt(argv, index, '--sha')
        index += 1
        break
      case '--branch':
        branch = valueAt(argv, index, '--branch')
        index += 1
        break
      case '--run':
        runId = positiveIntegerArgument(valueAt(argv, index, '--run'), '--run')
        index += 1
        break
      case '--event':
        event = valueAt(argv, index, '--event')
        index += 1
        break
      case '--workflow':
        workflow = valueAt(argv, index, '--workflow')
        index += 1
        break
      case '--repo':
        repo = valueAt(argv, index, '--repo')
        index += 1
        break
      case '--require':
        required = parseRequired(valueAt(argv, index, '--require'))
        index += 1
        break
      case '--wait':
        waitSeconds = positiveNumber(valueAt(argv, index, '--wait'), '--wait', true)
        index += 1
        break
      case '--poll':
        pollSeconds = positiveNumber(valueAt(argv, index, '--poll'), '--poll', false)
        index += 1
        break
      case '--json':
        json = true
        break
      default:
        throw new Error(`未知参数：${arg}`)
    }
  }
  return {
    help: false,
    options: {
      sha,
      branch,
      runId,
      event,
      workflow,
      repo,
      required,
      waitSeconds,
      pollSeconds,
      json,
    },
  }
}

function main(argv: readonly string[]): number {
  const json = argv.includes('--json')
  try {
    const parsed = parseArguments(argv)
    if (parsed.help) {
      process.stdout.write(`${USAGE}\n`)
      return 0
    }
    return runGate(parsed.options)
  } catch (error) {
    const message = errorOf(error).message
    if (json) {
      process.stdout.write(
        `${JSON.stringify({ required: [], checks: [], state: 'unavailable', error: message }, null, 2)}\n`,
      )
    } else {
      process.stderr.write(`[ci-gate] ${message}\n`)
    }
    return 2
  }
}

const entry = process.argv[1]
if (entry !== undefined && entry !== '' && resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)))
}
