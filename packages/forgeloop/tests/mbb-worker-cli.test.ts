import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Repository } from '../src/records/repository.js'
import type { MainlineConfig } from '../src/runtime/architecture-mainline.js'

interface SyncInvocation {
  readonly repo: Repository
  readonly config: MainlineConfig
  readonly head: string
  readonly signal: AbortSignal
}

interface Control {
  calls: SyncInvocation[]
  run: (call: SyncInvocation) => Promise<void>
}

const control = vi.hoisted((): Control => ({
  calls: [],
  run: () => Promise.resolve(),
}))

vi.mock('../src/runtime/architecture-collector.js', () => ({
  syncArchitectureMainline: (
    repo: Repository,
    config: MainlineConfig,
    head: string,
    signal: AbortSignal,
  ) => {
    const call = { repo, config, head, signal }
    control.calls.push(call)
    return control.run(call)
  },
}))

const argv = process.argv
const exit = process.exitCode
const knownSigterm = process.listeners('SIGTERM')
const head = 'a'.repeat(40)
let root = ''
let recordsRoot = ''
let errors: string[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fl-worker-cli-'))
  recordsRoot = join(root, 'records')
  errors = []
  control.calls.length = 0
  control.run = () => Promise.resolve()
  vi.spyOn(console, 'error').mockImplementation((message: unknown) => {
    errors.push(String(message))
  })
})

afterEach(() => {
  for (const call of control.calls) call.repo.close()
  for (const listener of process.listeners('SIGTERM'))
    if (!knownSigterm.includes(listener)) process.removeListener('SIGTERM', listener)
  process.argv = argv
  process.exitCode = exit
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

async function runCli(...args: string[]) {
  vi.resetModules()
  process.exitCode = 0
  process.argv = ['node', 'architecture-sync', ...args]
  await import('../src/cli/architecture-sync.js')
}

function invocation() {
  expect(control.calls).toHaveLength(1)
  const call = control.calls[0]
  if (!call) throw new Error('未收到后台采集请求')
  return call
}

it('rejects missing, malformed or unsafe worker arguments before opening records', async () => {
  const cases: readonly (readonly string[])[] = [
    [],
    ['example'],
    ['example', recordsRoot],
    ['example', '', head],
    ['example', recordsRoot, 'a'.repeat(39)],
    ['example', recordsRoot, 'A'.repeat(40)],
    ['../escape', recordsRoot, head],
  ]
  for (const args of cases) {
    errors.length = 0
    await runCli(...args)
    await vi.waitFor(() => expect(errors).toEqual(['需要项目、记录根和完整主线提交']))
    expect(process.exitCode).toBe(1)
    expect(control.calls).toHaveLength(0)
    expect(process.listeners('SIGTERM')).toHaveLength(knownSigterm.length)
    expect(existsSync(join(recordsRoot, 'projects'))).toBe(false)
  }
})

it('starts the worker, passes the project context and closes records after success', async () => {
  const task = Promise.withResolvers<void>()
  control.run = () => task.promise
  await runCli('example', recordsRoot, head)
  const call = invocation()
  expect(call.head).toBe(head)
  expect(call.config).toEqual({
    project: 'example',
    recordsRoot,
    projectPath: process.cwd(),
  })
  expect(call.repo.db.path).toBe(join(recordsRoot, 'projects', 'example', 'records.sqlite'))
  expect(call.signal.aborted).toBe(false)
  expect(call.repo.db.handle.isOpen).toBe(true)
  expect(process.listeners('SIGTERM')).toHaveLength(knownSigterm.length + 1)
  task.resolve()
  await vi.waitFor(() => expect(call.repo.db.handle.isOpen).toBe(false))
  expect(process.exitCode).toBe(0)
  expect(errors).toEqual([])
})

it('aborts the active worker through its SIGTERM handler and reports the interruption', async () => {
  control.run = (call) =>
    new Promise<void>((_, reject) => {
      call.signal.addEventListener(
        'abort',
        () => {
          reject(new Error('worker interrupted'))
        },
        { once: true },
      )
    })
  await runCli('example', recordsRoot, head)
  const call = invocation()
  const added = process.listeners('SIGTERM').filter((listener) => !knownSigterm.includes(listener))
  expect(added).toHaveLength(1)
  const listener = added[0]
  if (!listener) throw new Error('未注册 SIGTERM 处理器')
  const onAbort = vi.fn()
  call.signal.addEventListener('abort', onAbort)
  listener('SIGTERM')
  expect(call.signal.aborted).toBe(true)
  expect(onAbort).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(errors).toEqual(['worker interrupted']))
  expect(process.exitCode).toBe(1)
  expect(call.repo.db.handle.isOpen).toBe(false)
})

it('prints redacted, clipped failures and still closes the records database', async () => {
  control.run = () =>
    Promise.reject(new Error(`token=fixture-secret sk-${'b'.repeat(16)} ${'x'.repeat(500)}`))
  await runCli('example', recordsRoot, head)
  await vi.waitFor(() => expect(errors).toHaveLength(1))
  const printed = errors[0] ?? ''
  expect(process.exitCode).toBe(1)
  expect(printed).toHaveLength(380)
  expect(printed).toContain('token=[REDACTED]')
  expect(printed).toContain('sk-[REDACTED]')
  expect(printed).not.toContain('fixture-secret')
  expect(printed).not.toContain('b'.repeat(16))
  const call = invocation()
  expect(call.repo.db.handle.isOpen).toBe(false)
})
