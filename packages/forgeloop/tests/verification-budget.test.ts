import { spawnSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, resolve } from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  paidBudget,
  checkBudget,
  reserveStart,
  runWithBudget,
} from '../../../scripts/ts/verification-budget.ts'
import {
  VERIFICATION_TARGETS,
  isVerificationTarget,
} from '../../../scripts/ts/verification-container.ts'

const env = {
  FORGELOOP_VERIFY_BATCH: 'trial-1',
  FORGELOOP_VERIFY_MAX_STARTS: '2',
  FORGELOOP_VERIFY_TIMEOUT_SECONDS: '30',
}
const budget = { batch: 'trial-1', maxStarts: 2, timeoutSeconds: 30 }
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fl-budget-'))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('requires explicit limits only for paid scenarios', () => {
  for (const name of Object.keys(VERIFICATION_TARGETS)) {
    if (!isVerificationTarget(name)) throw Error('target')
    if (
      ['verify-plugin', 'verify-e2e', 'real-model-e2e', 'real-ops-e2e', 'real-self-e2e'].includes(
        name,
      )
    ) {
      expect(() => paidBudget(name, {})).toThrow(/FORGELOOP_VERIFY_BATCH/)
      expect(paidBudget(name, env)).toEqual(budget)
    } else expect(paidBudget(name, {})).toBeNull()
  }
})
it.each(['0', '-1', '1.5', '1e6', '', ' 1', '9007199254740992'])(
  'rejects an invalid limit %s',
  (value) => {
    for (const name of ['FORGELOOP_VERIFY_MAX_STARTS', 'FORGELOOP_VERIFY_TIMEOUT_SECONDS'])
      expect(() => paidBudget('real-self-e2e', { ...env, [name]: value })).toThrow(name)
  },
)
it('refuses ambiguous batch names and timer overflow', () => {
  expect(() => paidBudget('verify-e2e', { ...env, FORGELOOP_VERIFY_BATCH: '../bad' })).toThrow(
    /BATCH/,
  )
  expect(() =>
    paidBudget('verify-e2e', { ...env, FORGELOOP_VERIFY_TIMEOUT_SECONDS: '2147484' }),
  ).toThrow(/TIMEOUT/)
})
it('rejects paid CLI launches before Docker or credentials are touched', () => {
  const result = spawnSync(process.execPath, ['scripts/ts/docker-verify.ts', 'verify-plugin'], {
    cwd: resolve('../..'),
    env: { PATH: process.env['PATH'] },
    encoding: 'utf8',
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('FORGELOOP_VERIFY_BATCH')
})

it('preserves the batch across restarts, different targets and changes to the launch limits', () => {
  expect(reserveStart(dir, budget, 'real-self-e2e', 'one').number).toBe(1)
  expect(() => reserveStart(dir, budget, 'real-self-e2e', 'one')).toThrow()
  expect(() => reserveStart(dir, { ...budget, maxStarts: 3 }, 'real-self-e2e', 'two')).toThrow(
    /变更/,
  )
  expect(() =>
    reserveStart(dir, { ...budget, timeoutSeconds: 100 }, 'real-self-e2e', 'two'),
  ).toThrow(/变更/)
  expect(reserveStart(dir, budget, 'verify-e2e', 'two').number).toBe(2)
  expect(() => reserveStart(dir, budget, 'real-ops-e2e', 'three')).toThrow(/耗尽/)
  expect(reserveStart(dir, { ...budget, batch: 'trial-2' }, 'verify-plugin', 'four').number).toBe(1)
})
it('does not reset a damaged ledger', () => {
  writeFileSync(join(dir, 'starts.sqlite'), 'unreadable ledger')
  expect(() => reserveStart(dir, budget, 'verify-plugin', 'one')).toThrow()
})
it('admits a single process for the last slot', async () => {
  const script =
    "import {reserveStart} from './scripts/ts/verification-budget.ts';reserveStart(process.argv[1],{batch:'one',maxStarts:1,timeoutSeconds:30},'verify-plugin',process.argv[2])"
  const results = await Promise.allSettled(
    ['a', 'b'].map((run) =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, dir, run], {
        cwd: resolve('../..'),
      }),
    ),
  )
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(() =>
    reserveStart(dir, { ...budget, batch: 'one', maxStarts: 1 }, 'verify-plugin', 'c'),
  ).toThrow(/耗尽/)
})
it('stops on deadline, never credits a late success and charges the failed start', async () => {
  vi.useFakeTimers()
  const claim = reserveStart(dir, { ...budget, maxStarts: 1 }, 'real-self-e2e', 'run')
  const stop = vi.fn()
  const pending = runWithBudget(
    claim,
    new AbortController().signal,
    (signal) =>
      new Promise((resolveRun) => {
        signal.addEventListener('abort', () => resolveRun(0), { once: true })
      }),
    stop,
  )
  await vi.advanceTimersByTimeAsync(30000)
  expect(await pending).toBe(124)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(claim.status).toBe('timed_out')
  expect(() => reserveStart(dir, { ...budget, maxStarts: 1 }, 'real-self-e2e', 'new')).toThrow(
    /耗尽/,
  )
})
it('honors cancellation and cleans up completed timers', async () => {
  vi.useFakeTimers()
  const first = reserveStart(dir, budget, 'verify-e2e', 'run1')
  const stop = vi.fn()
  const start = vi.fn(() => Promise.resolve(0))
  expect(await runWithBudget(first, AbortSignal.abort(), start, stop)).toBe(130)
  expect(start).not.toHaveBeenCalled()
  const second = reserveStart(dir, budget, 'verify-e2e', 'run2')
  expect(await runWithBudget(second, new AbortController().signal, start, stop)).toBe(0)
  expect(second.status).toBe('completed')
  await vi.advanceTimersByTimeAsync(50000)
  expect(stop).not.toHaveBeenCalled()
})

it('does not charge checks and rejects an exhausted batch before another launch', async () => {
  checkBudget(dir, budget)
  const first = reserveStart(dir, budget, 'verify-plugin', 'first')
  checkBudget(dir, budget)
  const stop = vi.fn()
  const parent = new AbortController()
  const pending = runWithBudget(
    first,
    parent.signal,
    (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(Error('abort')))
      }),
    stop,
  )
  parent.abort()
  expect(await pending).toBe(130)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(first.status).toBe('cancelled')
  const second = reserveStart(dir, budget, 'verify-plugin', 'second')
  await expect(
    runWithBudget(
      second,
      new AbortController().signal,
      () => Promise.reject(Error('engine unavailable')),
      stop,
    ),
  ).rejects.toThrow('engine unavailable')
  expect(second.status).toBe('failed')
  expect(() => checkBudget(dir, budget)).toThrow(/耗尽/)
})
