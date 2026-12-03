import { asRecord } from '../domain/json.js'
import { prepareCommand } from './command-launch.js'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { sha256OfText } from '../domain/delivery.js'
import type { ForgeLoopConfig } from '../config.js'
import { clipText, loggerFor, redactText } from './log.js'

export interface TestRunRequest {
  readonly ctx?: Record<string, unknown>
  readonly config?: ForgeLoopConfig
  readonly cwd: string
  readonly argv: readonly string[]
  readonly timeoutMs: number
  readonly logPath: string
  readonly signal?: AbortSignal
}

export interface TestRunResult {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly logPath: string
  readonly logSha256: string
  readonly durationMs: number
  readonly output: string
}

const MAX_CAPTURE_BYTES = 16 * 1024 * 1024

function isSubprocessLike(value: unknown): value is SubprocessLike {
  const record = asRecord(value)
  if (record === undefined) return false
  return typeof record['terminate'] === 'function' && record['done'] instanceof Promise
}

interface SubprocessLike {
  stdout?: NodeJS.ReadableStream
  stderr?: NodeJS.ReadableStream
  done: Promise<{ exitCode: number | null }>
  terminate(): void
}

function hostSubprocess(
  ctx: unknown,
): { spawn(spec: Record<string, unknown>): SubprocessLike } | undefined {
  const record = asRecord(ctx)
  const get = record?.['get']
  const value: unknown =
    typeof get === 'function' ? Reflect.apply(get, ctx, ['subprocess']) : record?.['subprocess']
  const service = asRecord(value)
  const spawn = service?.['spawn']
  if (typeof spawn !== 'function') return undefined
  return {
    spawn: (spec) => {
      const spawned: unknown = Reflect.apply(spawn, service, [spec])
      if (!isSubprocessLike(spawned)) throw new Error('subprocess.spawn 返回值不符合接口')
      return spawned
    },
  }
}

interface ProcessOutcome {
  exitCode: number | null
  timedOut: boolean
  aborted: boolean
}

async function runProcess(
  request: TestRunRequest,
  subprocess: { spawn(spec: Record<string, unknown>): SubprocessLike } | undefined,
  collect: (chunk: Buffer) => void,
): Promise<ProcessOutcome> {
  let timedOut = false
  let aborted = false
  let exitCode: number | null
  if (subprocess) {
    const handle = subprocess.spawn({
      argv: request.argv,
      cwd: request.cwd,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 2000,
      env: { ...process.env },
      signal: request.signal,
    })
    handle.stdout?.on('data', (chunk: Buffer) => {
      collect(Buffer.from(chunk))
    })
    handle.stderr?.on('data', (chunk: Buffer) => {
      collect(Buffer.from(chunk))
    })
    // -1 表示不限：不建超时定时器，避免 setTimeout(..., 0) 立即终止命令。
    const timer =
      request.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            handle.terminate()
          }, request.timeoutMs)
        : undefined
    timer?.unref()
    const onAbort = () => {
      aborted = true
      handle.terminate()
    }
    request.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      exitCode = (await handle.done).exitCode
    } finally {
      if (timer) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    }
  } else {
    const launch = prepareCommand(request.argv)
    const child = spawn(launch.argv[0] ?? '', launch.argv.slice(1), {
      cwd: request.cwd,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
    })
    child.stdout.on('data', (chunk: Buffer) => {
      collect(Buffer.from(chunk))
    })
    child.stderr.on('data', (chunk: Buffer) => {
      collect(Buffer.from(chunk))
    })
    const timer =
      request.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            child.kill('SIGTERM')
          }, request.timeoutMs)
        : undefined
    timer?.unref()
    const onAbort = () => {
      aborted = true
      child.kill('SIGTERM')
    }
    request.signal?.addEventListener('abort', onAbort, { once: true })
    exitCode = await new Promise<number | null>((resolve) => {
      child.once('exit', (code) => {
        resolve(code)
      })
      child.once('error', () => {
        resolve(null)
      })
    }).finally(() => {
      if (timer) clearTimeout(timer)
      request.signal?.removeEventListener('abort', onAbort)
    })
  }

  return { exitCode, timedOut, aborted }
}

export async function runFormalTest(request: TestRunRequest): Promise<TestRunResult> {
  const started = Date.now()
  const collected: Buffer[] = []
  let captured = 0
  const config = request.config
  const logger = config && config.logging.level === 'debug' ? loggerFor(config) : null
  logger?.debug('command.start', {
    event: 'command.start',
    argv: request.argv,
    cwd: request.cwd,
    timeoutMs: request.timeoutMs,
    logPath: request.logPath,
  })

  const collect = (chunk: Buffer) => {
    if (captured >= MAX_CAPTURE_BYTES) return
    const room = MAX_CAPTURE_BYTES - captured
    const slice = chunk.length > room ? chunk.subarray(0, room) : chunk
    collected.push(slice)
    captured += slice.length
  }

  const subprocess = hostSubprocess(request.ctx)

  const outcome = await runProcess(request, subprocess, collect)
  const { exitCode, timedOut, aborted } = outcome
  const durationMs = Date.now() - started
  const output = Buffer.concat(collected).toString('utf8')
  const log = redactText(
    [
      `command: ${request.argv.map((part) => JSON.stringify(part)).join(' ')}`,
      `cwd: ${request.cwd}`,
      `started: ${new Date(started).toISOString()}`,
      `duration_ms: ${durationMs}`,
      `timed_out: ${timedOut}`,
      `aborted: ${aborted}`,
      `exit_code: ${exitCode === null ? 'null' : exitCode}`,
      '--- output ---',
      output,
    ].join('\n'),
  )
  mkdirSync(dirname(request.logPath), { recursive: true })
  writeFileSync(request.logPath, log, 'utf8')
  try {
    chmodSync(request.logPath, 0o600)
  } catch {
    // Windows 上无 POSIX 权限位。
  }
  logger?.debug('command.end', {
    event: 'command.end',
    argv: request.argv,
    exitCode,
    timedOut,
    aborted,
    durationMs,
    logPath: request.logPath,
    output: clipText(redactText(output)),
  })
  return {
    exitCode,
    timedOut,
    aborted,
    logPath: request.logPath,
    logSha256: sha256OfText(log),
    durationMs,
    output: redactText(output),
  }
}
