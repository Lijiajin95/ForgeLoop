import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveConfig } from '../src/config.js'
import { VerificationCheckRegistry } from '../src/runtime/verification-checks.js'
import * as commands from '../src/runtime/workspace.js'
import * as controls from '../src/runtime/verification-controls.js'
import type { TestRunRequest } from '../src/runtime/formal-test.js'

const reqId = 'req-check-reuse'
const head = 'a'.repeat(40)
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-registry-race-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function setup(argv: string[] = ['node', '--version']) {
  const config = resolveConfig(
    { project: 'test', projectPath: dir, recordsRoot: join(dir, '.records') },
    dir,
  )
  const formalTest = vi.fn((input: TestRunRequest) =>
    Promise.resolve({
      exitCode: 0,
      timedOut: false,
      aborted: false,
      durationMs: 10,
      output: 'passed',
      logPath: input.logPath,
      logSha256: 'c'.repeat(64),
    }),
  )
  const registry = new VerificationCheckRegistry({
    config,
    ctx: {},
    formalTest,
    now: () => '2026-12-01T00:00:00Z',
  })
  const scenario = {
    scenario: 'Validate archive',
    acceptanceCriterion: 'readable',
    method: 'run',
    required: true,
  }
  const checks = ['first', 'second', 'third'].map((label) => ({
    label,
    argv,
    expectFailure: false,
    expectedOutput: '',
    category: 'integration' as const,
  }))
  const handle = registry.activate({
    reqId,
    head,
    candidateSha256: 'b'.repeat(64),
    workspace: dir,
    dir: join(dir, 'evidence'),
    signal: new AbortController().signal,
    timeoutMs: 3000,
    plan: {
      scenarios: [
        { ...scenario, scenario: 'Older plan without commands' },
        { ...scenario, checks },
      ],
    },
  })
  vi.spyOn(commands, 'requireGit').mockResolvedValue(head)
  return { registry, formalTest, handle }
}

describe('failure to inspect ignored files when considering verification result reuse', () => {
  it.each([1, 2])(
    'runs the command again when inspection %i fails and preserves evidence',
    async (failAt) => {
      const { registry, formalTest, handle } = setup()
      let inspection = 0
      vi.spyOn(commands, 'git').mockImplementation((_cwd, argv) => {
        if (argv[0] === 'ls-files' && ++inspection === failAt)
          return Promise.reject(new Error('Git temporarily unavailable'))
        return Promise.resolve({ code: 0, stdout: '', stderr: '' })
      })
      const first = await registry.run(reqId, 'first')
      const second = await registry.run(reqId, 'second')
      expect(first.ok).toBe(true)
      expect(second.ok).toBe(true)
      expect(second.data).not.toHaveProperty('reusedFrom')
      expect(formalTest).toHaveBeenCalledTimes(2)
      const third = await registry.run(reqId, 'third')
      expect(third.data?.['reusedFrom']).toBe('second')
      expect(formalTest).toHaveBeenCalledTimes(2)
      expect(registry.snapshot(reqId, handle.token)?.runs.map((row) => row.durationMs)).toEqual([
        10, 10, 0,
      ])
      handle.release()
    },
  )

  it('retains the category of a command that failed before returning a process result', async () => {
    const { registry, formalTest, handle } = setup()
    formalTest.mockRejectedValueOnce(new Error('runner disconnected'))
    const result = await registry.run(reqId, 'first')
    expect(result.text).toContain('测试命令执行异常：runner disconnected')
    expect(registry.snapshot(reqId, handle.token)?.runs).toMatchObject([
      { label: 'first', category: 'integration', exitCode: null, logPath: '', durationMs: 0 },
    ])
    handle.release()
  })

  it('removes the sensitivity patch when the worker reports a failure without a command result', async () => {
    const { registry, handle } = setup()
    vi.spyOn(controls, 'executeVerificationControls').mockResolvedValueOnce({
      results: [],
      issues: ['对照副本不存在'],
    })
    const result = await registry.writeControl(reqId, {
      label: 'first',
      patch:
        'diff --git a/src/business.ts b/src/business.ts\n--- a/src/business.ts\n+++ b/src/business.ts\n@@ -1 +1 @@\n-before\n+after\n',
      expectedFailureOutput: 'target rule broken',
    })
    expect(result.ok).toBe(false)
    expect(result.text).toContain('对照副本不存在')
    expect(result.text).toContain('未取得执行结果')
    expect(existsSync(join(dir, 'verification', 'controls', 'first.patch'))).toBe(false)
    handle.release()
  })
})

it('binds a missing-script failure to materials written during the HEAD lookup', async () => {
  const { registry, handle, formalTest } = setup(['node', 'verification/missing.js'])
  const reading = Promise.withResolvers<void>()
  const release = Promise.withResolvers<string>()
  vi.mocked(commands.requireGit).mockImplementationOnce(() => {
    reading.resolve()
    return release.promise
  })
  const pending = registry.run(reqId, 'first')
  await reading.promise
  const written = registry.writeMaterial(reqId, {
    path: 'verification/current.txt',
    content: 'new evidence',
  })
  expect(written.ok).toBe(true)
  release.resolve(head)
  const failure = await pending
  expect(failure.text).toContain('验证脚本未创建：verification/missing.js')
  expect(formalTest).not.toHaveBeenCalled()
  expect(registry.snapshot(reqId, handle.token)?.runs).toEqual([])
  expect(failure.data).toMatchObject({ exitCode: null, executed: false })
  expect(failure.data?.['materialsSha256']).toMatch(/^[a-f0-9]{64}$/u)
  handle.release()
})

it('distinguishes a reused record from reading that same record again', async () => {
  const { registry, formalTest, handle } = setup()
  vi.spyOn(commands, 'git').mockResolvedValue({ code: 0, stdout: '', stderr: '' })
  await registry.run(reqId, 'first')
  const reused = await registry.run(reqId, 'second')
  const repeated = await registry.run(reqId, 'second')
  expect(reused.text).toContain('复用 first 的原始结果')
  expect(repeated.text).toContain('返回上一次的真实结果')
  expect(repeated.data?.['reusedFrom']).toBe('first')
  expect(formalTest).toHaveBeenCalledOnce()
  handle.release()
})
