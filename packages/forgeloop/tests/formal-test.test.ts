import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { runFormalTest } from '../src/runtime/formal-test.js'

let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forgeloop-formal-'))
})

afterEach(() => {
  rmSync(dir, { maxRetries: 10, retryDelay: 50, recursive: true, force: true })
})

function logPath(name: string): string {
  return join(dir, 'logs', `${name}.log`)
}

describe('formal test runner without a subprocess service', () => {
  it('runs the approved argv, captures output and records the exit code', async () => {
    const result = await runFormalTest({
      cwd: dir,
      argv: ['node', '-e', 'console.log("ok")'],
      timeoutMs: 5000,
      logPath: logPath('success'),
    })
    expect(result.exitCode).toBe(0)
    expect(result.timedOut).toBe(false)
    expect(result.aborted).toBe(false)
    expect(result.output).toContain('ok')
    expect(existsSync(result.logPath)).toBe(true)
    const log = readFileSync(result.logPath, 'utf8')
    expect(log).toContain('exit_code: 0')
    expect(log).toContain('--- output ---')
    expect(result.logSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('records a non-zero exit code without inventing success', async () => {
    const result = await runFormalTest({
      cwd: dir,
      argv: ['node', '-e', 'console.log("all tests passed"); process.exit(3)'],
      timeoutMs: 5000,
      logPath: logPath('failure'),
    })
    expect(result.output).toContain('all tests passed')
    expect(result.exitCode).toBe(3)
    expect(result.timedOut).toBe(false)
  })

  it('records a missing executable as an error instead of throwing', async () => {
    const result = await runFormalTest({
      cwd: dir,
      argv: ['fl-command-that-does-not-exist'],
      timeoutMs: 2000,
      logPath: logPath('missing'),
    })
    expect(result.exitCode).toBeNull()
    expect(result.timedOut).toBe(false)
  })

  it('terminates a test that exceeds its timeout', async () => {
    const result = await runFormalTest({
      cwd: dir,
      argv: ['node', '-e', 'setTimeout(() => {}, 10000)'],
      timeoutMs: 100,
      logPath: logPath('timeout'),
    })
    expect(result.timedOut).toBe(true)
    expect(readFileSync(result.logPath, 'utf8')).toContain('timed_out: true')
    expect(result.exitCode).toBeNull()
  })

  it('treats timeoutMs -1 as unlimited and lets the command finish', async () => {
    const result = await runFormalTest({
      cwd: dir,
      argv: ['node', '-e', 'setTimeout(() => console.log("done"), 100)'],
      timeoutMs: -1,
      logPath: logPath('unlimited'),
    })
    expect(result.exitCode).toBe(0)
    expect(result.timedOut).toBe(false)
    expect(result.output).toContain('done')
  })

  it('terminates a test when its signal aborts', async () => {
    const controller = new AbortController()
    setTimeout(() => {
      controller.abort()
    }, 50)
    const result = await runFormalTest({
      cwd: dir,
      argv: ['node', '-e', 'setTimeout(() => {}, 10000)'],
      timeoutMs: 5000,
      logPath: logPath('aborted'),
      signal: controller.signal,
    })
    expect(result.aborted).toBe(true)
    expect(result.exitCode).toBeNull()
  })
})

interface FakeHandle {
  stdout: PassThrough
  stderr: PassThrough
  done: Promise<{ exitCode: number | null }>
  terminate(): void
}

function fakeSubprocess(options: { terminateExit?: number | null } = {}) {
  let resolveDone: (value: { exitCode: number | null }) => void = () => undefined
  let terminated = false
  const handle: FakeHandle = {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    done: new Promise((resolve) => {
      resolveDone = resolve
    }),
    terminate() {
      terminated = true
      resolveDone({ exitCode: options.terminateExit ?? null })
    },
  }
  return {
    ctx: {
      get: (name: string) => (name === 'subprocess' ? { spawn: () => handle } : undefined),
    },
    handle,
    finish(exitCode: number) {
      resolveDone({ exitCode })
    },
    terminated: () => terminated,
  }
}

describe('formal test runner through the subprocess service', () => {
  it('uses the injected subprocess service and streams both pipes into the log', async () => {
    const fake = fakeSubprocess()
    const run = runFormalTest({
      ctx: fake.ctx,
      cwd: dir,
      argv: ['node', '-e', 'process.exit(0)'],
      timeoutMs: 5000,
      logPath: logPath('service'),
    })
    fake.handle.stdout.write('out-line\n')
    fake.handle.stderr.write('err-line\n')
    fake.finish(0)
    const result = await run
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('out-line')
    expect(result.output).toContain('err-line')
    expect(fake.terminated()).toBe(false)
  })

  it('asks the service to terminate on timeout', async () => {
    const fake = fakeSubprocess()
    const result = await runFormalTest({
      ctx: fake.ctx,
      cwd: dir,
      argv: ['node', '-e', 'process.exit(0)'],
      timeoutMs: 20,
      logPath: logPath('service-timeout'),
    })
    expect(result.timedOut).toBe(true)
    expect(fake.terminated()).toBe(true)
  })

  it('does not terminate a service-backed command when timeoutMs is -1', async () => {
    const fake = fakeSubprocess()
    const run = runFormalTest({
      ctx: fake.ctx,
      cwd: dir,
      argv: ['node', '-e', 'process.exit(0)'],
      timeoutMs: -1,
      logPath: logPath('service-unlimited'),
    })
    fake.finish(0)
    const result = await run
    expect(result.exitCode).toBe(0)
    expect(result.timedOut).toBe(false)
    expect(fake.terminated()).toBe(false)
  })

  it('asks the service to terminate when aborted', async () => {
    const fake = fakeSubprocess()
    const controller = new AbortController()
    setTimeout(() => {
      controller.abort()
    }, 20)
    const result = await runFormalTest({
      ctx: fake.ctx,
      cwd: dir,
      argv: ['node', '-e', 'process.exit(0)'],
      timeoutMs: 5000,
      logPath: logPath('service-abort'),
      signal: controller.signal,
    })
    expect(result.aborted).toBe(true)
    expect(fake.terminated()).toBe(true)
  })

  it('redacts secrets in the captured output and the evidence log', async () => {
    const result = await runFormalTest({
      cwd: dir,
      argv: [
        'node',
        '-e',
        'console.log("api_key=abcd1234 sk-live-9876543210 Bearer abcdefghijklmnop")',
      ],
      timeoutMs: 5000,
      logPath: logPath('secrets'),
    })
    expect(result.output).not.toContain('abcd1234')
    expect(result.output).not.toContain('9876543210')
    expect(result.output).toContain('api_key=[REDACTED]')
    const log = readFileSync(result.logPath, 'utf8')
    expect(log).not.toContain('abcd1234')
    expect(log).toContain('sk-[REDACTED]')
  })
})
