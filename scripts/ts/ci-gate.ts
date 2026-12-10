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

const ROOT = resolve(import.meta.dirname, '../..')
const DEFAULT_REQUIRED = 'quality,security'
const USAGE = `用法：node scripts/ts/ci-gate.ts [--sha <sha>] [--branch <branch>] [--repo <owner/name>] [--require quality,security] [--wait <seconds>] [--poll <seconds>] [--json]

退出码：0=必需 check 全部 success；1=存在失败；2=gh 不可用或无法解析；3=待定或必需 check 缺失（给了 --wait 会轮询到超时）。`

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

export function parseCheckRuns(value: unknown): readonly CheckRun[] {
  if (!isRecord(value)) throw new Error('check-runs 响应不是对象')
  const raw = value['check_runs']
  if (!isUnknownArray(raw)) throw new Error('check-runs 响应缺少 check_runs 数组')
  const checks: CheckRun[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const name = item['name']
    if (typeof name !== 'string' || name === '') continue
    const rawStatus = item['status']
    const rawConclusion = item['conclusion']
    checks.push({
      name,
      status: typeof rawStatus === 'string' ? rawStatus : 'queued',
      conclusion: typeof rawConclusion === 'string' ? rawConclusion : null,
    })
  }
  return checks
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
    const latest = matches[matches.length - 1]
    if (latest === undefined) {
      pending.push(name)
      continue
    }
    if (latest.status !== 'completed') {
      pending.push(name)
      continue
    }
    if (latest.conclusion === 'success') continue
    failed.push(name)
  }
  const state: CheckState = failed.length > 0 ? 'fail' : pending.length > 0 ? 'pending' : 'pass'
  return { state, required: input.required, checks: input.checks, failed, pending }
}

export function remoteRepo(remote: string): string | null {
  const trimmed = remote.trim().replace(/\/+$/, '')
  const ssh = /^[^@\s]+@[^:\s]+:(.+)$/.exec(trimmed)
  const url = /^(?:https?|ssh):\/\/[^/]+\/(.+)$/.exec(trimmed)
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

function ghApi(path: string): unknown {
  const result = runProcess('gh', ['api', path])
  if (!result.ok) throw new Error(`gh api ${path} 失败：${detailOf(result)}`)
  try {
    const parsed: unknown = JSON.parse(result.stdout)
    return parsed
  } catch {
    throw new Error(`gh api ${path} 输出不是合法 JSON`)
  }
}

function readOriginRepo(): string | null {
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
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null
}

function readGitHead(): string {
  const head = commitShaOf('HEAD')
  if (head === null) throw new Error('无法读取当前提交')
  return head
}

function resolveSha(options: GateOptions, repo: string): string {
  if (options.sha !== null) {
    const sha = commitShaOf(options.sha)
    if (sha === null) {
      throw new Error(`无法在本地解析提交 ${options.sha}；--sha 必须是可验证的本地提交`)
    }
    return sha
  }
  if (options.branch !== null) {
    const response = ghApi(`repos/${repo}/commits/${options.branch}`)
    if (!isRecord(response)) throw new Error(`无法解析分支 ${options.branch} 的提交`)
    const sha = response['sha']
    if (typeof sha !== 'string' || sha === '') {
      throw new Error(`无法解析分支 ${options.branch} 的提交`)
    }
    return sha
  }
  return readGitHead()
}

function readChecks(repo: string, sha: string): readonly CheckRun[] {
  return parseCheckRuns(ghApi(`repos/${repo}/commits/${sha}/check-runs?per_page=100`))
}

function sleep(milliseconds: number): void {
  const cell = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(cell, 0, 0, milliseconds)
}

interface GateOptions {
  readonly sha: string | null
  readonly branch: string | null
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

function writeHuman(outcome: GateOutcome): void {
  const head = `${outcome.repo}@${outcome.sha.slice(0, 12)}`
  const required = outcome.required.join('、')
  if (outcome.state === 'pass') {
    process.stdout.write(`[ci-gate] PASS：${head} 必需 check 全部 success（${required}）\n`)
    return
  }
  if (outcome.state === 'fail') {
    process.stderr.write(
      `[ci-gate] FAIL：${head} 失败 check：${outcome.failed.join('、')}${
        outcome.pending.length === 0 ? '' : `；未完成：${outcome.pending.join('、')}`
      }\n`,
    )
    return
  }
  if (outcome.state === 'pending') {
    process.stderr.write(
      `[ci-gate] PENDING：${head} 未完成或缺失 check：${outcome.pending.join('、')}；可加 --wait <秒> 轮询\n`,
    )
    return
  }
  process.stderr.write(
    `[ci-gate] UNAVAILABLE：${head} 无法读取 check 状态：${outcome.message}（按未通过处理）\n`,
  )
}

function poll(options: GateOptions, repo: string, sha: string): GateOutcome {
  const deadline = Date.now() + options.waitSeconds * 1000
  for (;;) {
    let checks: readonly CheckRun[] | null
    try {
      checks = readChecks(repo, sha)
    } catch (error) {
      return {
        sha,
        repo,
        required: options.required,
        checks: [],
        state: 'unavailable',
        failed: [],
        pending: [],
        message: errorOf(error).message,
      }
    }
    const verdict = evaluateChecks({ required: options.required, checks })
    const expired = Date.now() >= deadline
    if (verdict.state !== 'pending' || expired) {
      return {
        sha,
        repo,
        required: options.required,
        checks: verdict.checks,
        state: verdict.state,
        failed: verdict.failed,
        pending: verdict.pending,
        message: '',
      }
    }
    const remaining = Math.max(0, deadline - Date.now())
    sleep(Math.min(options.pollSeconds * 1000, remaining))
  }
}

function runGate(options: GateOptions): number {
  const repo = options.repo === null ? readOriginRepo() : options.repo
  if (repo === null) {
    throw new Error('无法从 origin 解析 GitHub 仓库，请用 --repo <owner/name> 指定')
  }
  const sha = resolveSha(options, repo)
  return emit(poll(options, repo, sha), options.json)
}

function positiveNumber(raw: string, flag: string, allowZero: boolean): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new Error(`${flag} 需要${allowZero ? '非负' : '正'}数字，收到：${raw}`)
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
  return { help: false, options: { sha, branch, repo, required, waitSeconds, pollSeconds, json } }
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
