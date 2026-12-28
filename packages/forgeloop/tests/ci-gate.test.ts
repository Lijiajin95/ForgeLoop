import { describe, expect, it } from 'vitest'
import { evaluateCiChecks } from '../src/domain/ci-status.js'
import { createCiGate } from '../src/runtime/ci-gate.js'
import {
  evaluateChecks,
  evaluateRun,
  parseWorkflowJobs,
  parseWorkflowRun,
  parseWorkflowRuns,
  selectWorkflowRun,
} from '../../../scripts/ts/ci-gate.ts'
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

  it('does not let an old success mask a newer pending or failed check', () => {
    expect(
      evaluateCiChecks({
        required: ['quality'],
        checks: [
          { name: 'quality', status: 'completed', conclusion: 'success' },
          { name: 'quality', status: 'in_progress', conclusion: null },
        ],
      }).state,
    ).toBe('pending')
    expect(
      evaluateCiChecks({
        required: ['quality'],
        checks: [
          { name: 'quality', status: 'completed', conclusion: 'success' },
          { name: 'quality', status: 'completed', conclusion: 'failure' },
        ],
      }).state,
    ).toBe('fail')
    expect(
      evaluateCiChecks({
        required: ['quality'],
        checks: [
          { name: 'quality', status: 'completed', conclusion: 'failure' },
          { name: 'quality', status: 'completed', conclusion: 'success' },
        ],
      }).state,
    ).toBe('fail')
  })

  it.each(['cancelled', 'skipped', 'timed_out', 'startup_failure', 'neutral', 'stale'])(
    'treats a completed %s required check as failure',
    (conclusion) => {
      expect(
        evaluateCiChecks({
          required: ['quality'],
          checks: [{ name: 'quality', status: 'completed', conclusion }],
        }).state,
      ).toBe('fail')
    },
  )
})

describe('script CI check evaluation', () => {
  const required = ['quality', 'security']

  it('is independent of check order and fails closed on duplicate outcomes', () => {
    const success = { name: 'quality', status: 'completed', conclusion: 'success' }
    const pending = { name: 'quality', status: 'in_progress', conclusion: null }
    const failure = { name: 'quality', status: 'completed', conclusion: 'failure' }
    expect(evaluateChecks({ required: ['quality'], checks: [success, pending] }).state).toBe(
      'pending',
    )
    expect(evaluateChecks({ required: ['quality'], checks: [pending, success] }).state).toBe(
      'pending',
    )
    expect(evaluateChecks({ required: ['quality'], checks: [success, failure] }).state).toBe('fail')
    expect(evaluateChecks({ required: ['quality'], checks: [failure, success] }).state).toBe('fail')
  })

  it.each(['cancelled', 'skipped', 'timed_out', 'failure'])(
    'rejects a required check ending as %s',
    (conclusion) => {
      expect(
        evaluateChecks({
          required,
          checks: [
            { name: 'quality', status: 'completed', conclusion },
            { name: 'security', status: 'completed', conclusion: 'success' },
          ],
        }).state,
      ).toBe('fail')
    },
  )
})

describe('workflow run binding', () => {
  const sha = 'a'.repeat(40)
  const rawRun = (overrides: Record<string, unknown> = {}) => ({
    id: 52158009414,
    run_attempt: 1,
    status: 'in_progress',
    conclusion: null,
    head_sha: sha,
    head_branch: 'main',
    event: 'push',
    path: '.github/workflows/quality.yml',
    name: 'Engineering quality',
    created_at: '2026-12-27T19:13:34Z',
    updated_at: '2026-12-27T19:30:00Z',
    run_started_at: '2026-12-27T19:13:34Z',
    ...overrides,
  })
  const branchSuccess = rawRun({
    id: 52147512109,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    head_branch: 'fix/kb-rebuild-merge',
    event: 'workflow_dispatch',
    created_at: '2026-12-27T17:47:59Z',
  })
  const mainPending = rawRun()
  const heavyFailure = rawRun({
    id: 52181454902,
    status: 'completed',
    conclusion: 'failure',
    path: '.github/workflows/heavy-daily.yml',
    name: 'Daily heavy verification',
    event: 'schedule',
    created_at: '2026-12-27T22:30:17Z',
  })
  const target = {
    sha,
    branch: 'main',
    event: 'push',
    workflow: 'quality.yml',
  }
  const rawJob = (name: string, conclusion: string | null, status = 'completed') => ({
    name,
    status,
    conclusion,
  })
  const parsedJob = (name: string, conclusion: string | null, status = 'completed') =>
    parseWorkflowJobs({ jobs: [rawJob(name, conclusion, status)] })[0] ??
    (() => {
      throw new Error('missing parsed job')
    })()
  const parsedRun = (raw: Record<string, unknown>) => parseWorkflowRun(raw)

  it('selects the target main push run regardless of API order and ignores another branch success', () => {
    const runs = parseWorkflowRuns({
      workflow_runs: [branchSuccess, heavyFailure, mainPending],
    })
    expect(selectWorkflowRun(runs, target)?.id).toBe(52158009414)
    expect(
      selectWorkflowRun(
        parseWorkflowRuns({ workflow_runs: [mainPending, heavyFailure, branchSuccess] }),
        target,
      )?.id,
    ).toBe(52158009414)
  })

  it('reproduces the old branch success while the main push is still pending', () => {
    const selected = selectWorkflowRun(
      parseWorkflowRuns({ workflow_runs: [branchSuccess, mainPending] }),
      target,
    )
    expect(selected?.id).toBe(52158009414)
    const verdict = evaluateRun({
      required: ['quality', 'security'],
      run: selected ?? parsedRun(mainPending),
      jobs: [],
      previousAttempts: [],
    })
    expect(verdict.state).toBe('pending')
    expect(verdict.run.id).toBe(52158009414)
  })

  it('rejects the main push when its target run failed despite an old branch success', () => {
    const selected = selectWorkflowRun(
      parseWorkflowRuns({
        workflow_runs: [
          branchSuccess,
          rawRun({ status: 'completed', conclusion: 'failure', run_attempt: 2 }),
        ],
      }),
      target,
    )
    const verdict = evaluateRun({
      required: ['quality', 'security'],
      run:
        selected ??
        parsedRun(rawRun({ status: 'completed', conclusion: 'failure', run_attempt: 2 })),
      jobs: [parsedJob('quality', 'failure'), parsedJob('security', 'success')],
      previousAttempts: [{ attempt: 1, status: 'completed', conclusion: 'failure' }],
    })
    expect(verdict.state).toBe('fail')
    expect(verdict.run.id).toBe(52158009414)
  })

  it('retains the first failed attempt when a same-run retry succeeds with reused jobs', () => {
    const selected = selectWorkflowRun(
      parseWorkflowRuns({
        workflow_runs: [
          branchSuccess,
          rawRun({
            status: 'completed',
            conclusion: 'success',
            run_attempt: 2,
            updated_at: '2026-12-28T02:55:08Z',
          }),
        ],
      }),
      target,
    )
    const verdict = evaluateRun({
      required: ['quality', 'security'],
      run:
        selected ??
        parsedRun(rawRun({ status: 'completed', conclusion: 'success', run_attempt: 2 })),
      jobs: [parsedJob('quality', 'success'), parsedJob('security', 'success')],
      previousAttempts: [{ attempt: 1, status: 'completed', conclusion: 'failure' }],
    })
    expect(verdict.state).toBe('pass')
    expect(verdict.run.runAttempt).toBe(2)
    expect(verdict.previousAttempts).toEqual([
      { attempt: 1, status: 'completed', conclusion: 'failure' },
    ])
  })

  it('handles missing, cancelled, skipped and timed-out jobs without array-order dependence', () => {
    const run = parsedRun(rawRun({ status: 'completed', conclusion: 'success' }))
    const missing = evaluateRun({
      required: ['quality', 'security'],
      run,
      jobs: [parsedJob('quality', 'success')],
      previousAttempts: [],
    })
    expect(missing.state).toBe('pending')
    expect(missing.pending).toEqual(['security'])

    for (const conclusion of ['cancelled', 'skipped', 'timed_out']) {
      const failed = evaluateRun({
        required: ['quality'],
        run,
        jobs: [parsedJob('quality', conclusion)],
        previousAttempts: [],
      })
      expect(failed.state).toBe('fail')
    }
    expect(
      evaluateRun({
        required: ['quality'],
        run: parsedRun(rawRun({ status: 'completed', conclusion: 'cancelled' })),
        jobs: [parsedJob('quality', 'success')],
        previousAttempts: [],
      }).state,
    ).toBe('fail')
    expect(
      evaluateRun({
        required: ['quality'],
        run: parsedRun(rawRun({ status: 'completed', conclusion: 'success' })),
        jobs: [parsedJob('quality', 'success', 'in_progress')],
        previousAttempts: [],
      }).state,
    ).toBe('pending')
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
