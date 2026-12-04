import { describe, expect, it } from 'vitest'
import { evaluateCiChecks } from '../src/domain/ci-status.js'
import { createCiGate } from '../src/runtime/ci-gate.js'
import { asyncResult } from './support/runtime.js'

describe('CI check evaluation', () => {
  it('passes only when every required check completed successfully', () => {
    expect(
      evaluateCiChecks({
        required: ['quality', 'full'],
        checks: [
          { name: 'quality', status: 'completed', conclusion: 'success' },
          { name: 'full', status: 'completed', conclusion: 'success' },
          { name: 'extra', status: 'completed', conclusion: 'failure' },
        ],
      }).state,
    ).toBe('pass')
  })

  it('fails when a required check completed without success', () => {
    const verdict = evaluateCiChecks({
      required: ['quality', 'full'],
      checks: [
        { name: 'quality', status: 'completed', conclusion: 'success' },
        { name: 'full', status: 'completed', conclusion: 'failure' },
      ],
    })
    expect(verdict.state).toBe('fail')
    expect(verdict.failed).toEqual(['full'])
  })

  it('treats an unreported required check as pending, and skipped as failure', () => {
    expect(
      evaluateCiChecks({
        required: ['quality', 'full'],
        checks: [{ name: 'quality', status: 'completed', conclusion: 'success' }],
      }),
    ).toMatchObject({ state: 'pending', pending: ['full'] })
    expect(
      evaluateCiChecks({
        required: ['quality'],
        checks: [{ name: 'quality', status: 'completed', conclusion: 'skipped' }],
      }).state,
    ).toBe('fail')
  })
})

describe('CI gate', () => {
  function gateWith(
    readChecks: () => Promise<
      readonly { name: string; status: string; conclusion: string | null }[]
    >,
  ) {
    let clock = 0
    const sleeps: number[] = []
    const gate = createCiGate({
      ci: {
        enabled: true,
        repo: 'owner/repo',
        requiredChecks: ['quality'],
        timeoutSeconds: 60,
        pollSeconds: 5,
      },
      readChecks,
      now: () => clock,
      sleep: (ms) =>
        asyncResult(() => {
          sleeps.push(ms)
          clock += ms
        }),
    })
    return { gate, sleeps }
  }

  it('waits for pending checks and reports pass', async () => {
    const queue = [
      [{ name: 'quality', status: 'in_progress', conclusion: null }],
      [{ name: 'quality', status: 'completed', conclusion: 'success' }],
    ]
    const { gate, sleeps } = gateWith(() => asyncResult(() => queue.shift() ?? []))
    await expect(gate.wait({ sha: 'a'.repeat(40) })).resolves.toMatchObject({ ok: true })
    expect(sleeps).toEqual([5000])
  })

  it('fails fast on a completed failure and times out while pending', async () => {
    const failing = gateWith(() =>
      asyncResult(() => [{ name: 'quality', status: 'completed', conclusion: 'failure' }]),
    )
    await expect(failing.gate.wait({ sha: 'b'.repeat(40) })).resolves.toMatchObject({
      ok: false,
      state: 'fail',
    })

    const stuck = gateWith(() =>
      asyncResult(() => [{ name: 'quality', status: 'queued', conclusion: null }]),
    )
    await expect(stuck.gate.wait({ sha: 'c'.repeat(40) })).resolves.toMatchObject({
      ok: false,
      state: 'pending',
    })
    expect(stuck.sleeps).toHaveLength(12)
  })

  it('reports unavailable when the provider cannot be read', async () => {
    const { gate } = gateWith(() =>
      asyncResult(() => {
        throw new Error('gh: command not found')
      }),
    )
    await expect(gate.wait({ sha: 'd'.repeat(40) })).resolves.toMatchObject({
      ok: false,
      state: 'unavailable',
    })
  })
})
