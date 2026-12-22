import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseJsonRecord, recordFieldOf } from './support/runtime.js'

const root = resolve(import.meta.dirname, '../../..')
let directory = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'forgeloop-architecture-experiment-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

function run(input: unknown) {
  const path = join(directory, 'experiment.json')
  writeFileSync(path, JSON.stringify(input))
  return spawnSync(process.execPath, ['scripts/ts/architecture-experiment.ts', path], {
    cwd: root,
    encoding: 'utf8',
  })
}

function fixture() {
  const valid = execFileSync(process.execPath, ['scripts/ts/contracts.ts', '--report'], {
    cwd: root,
    encoding: 'utf8',
  })
  const report = parseJsonRecord(valid)
  writeFileSync(join(directory, 'valid.json'), valid)
  writeFileSync(
    join(directory, 'violation.json'),
    JSON.stringify({
      ...report,
      status: 'violations',
      violations: [
        {
          id: 'e'.repeat(64),
          rule: 'dependency-direction',
          source: 'domain/example.ts',
          target: 'runtime/example.ts',
          message: 'a violation identified by the independent checker',
        },
        {
          id: 'd'.repeat(64),
          rule: 'dependency-direction',
          source: 'domain/second.ts',
          target: 'runtime/second.ts',
          message: 'a second violation in the same round',
        },
      ],
    }),
  )
  const setup = {
    startCommit: 'f'.repeat(40),
    model: 'model-snapshot',
    dshVersion: 'dsh-version',
    functionalSuiteSha256: 'a'.repeat(64),
    taskSequenceSha256: 'b'.repeat(64),
    policySha256: report['policySha256'],
    checkerSha256: report['checkerSha256'],
    timeBudgetMs: 500,
    tokenBudget: 200,
  }
  const delivered = {
    taskId: 'cross-module',
    outcome: 'delivered',
    firstCandidate: 'violation.json',
    retained: 'valid.json',
    elapsedMs: 200,
    tokens: 72,
    interventions: 0,
  }
  const blocked = {
    taskId: 'follow-up',
    outcome: 'dependency-blocked',
    firstCandidate: null,
    retained: 'violation.json',
    elapsedMs: 0,
    tokens: null,
    interventions: null,
  }
  const runs = ['A', 'B', 'C', 'D'].map((group) => ({
    group,
    repetition: 1,
    setup,
    rounds: [delivered, blocked],
  }))
  return { schemaVersion: 1, tasks: ['cross-module', 'follow-up'], runs }
}

describe('architecture experiment report', () => {
  it('keeps blocked rounds and missing measurements in each treatment denominator', () => {
    const result = run(fixture())
    expect(result.status, result.stderr).toBe(0)
    const report = parseJsonRecord(result.stdout)
    expect(report['kind']).toBe('architecture-experiment')
    const groups = recordFieldOf(report, 'groups')
    for (const name of ['A', 'B', 'C', 'D']) {
      expect(groups[name]).toMatchObject({
        rounds: 2,
        delivered: 1,
        firstCandidate: { observed: 1, withViolations: 1, missing: 1 },
        retained: { observed: 2, violationRounds: 1, violationCount: 2, missing: 0 },
        tokens: { observedTotal: 72, missing: 1 },
        interventions: { observedTotal: 0, missing: 1 },
      })
    }
  })

  it('preserves overruns and rejects evidence from a different rule version', () => {
    const benchmark = fixture()
    const runs = benchmark.runs.map((run) => ({
      ...run,
      rounds: run.rounds.map((round) => ({ ...round, elapsedMs: 600 })),
    }))
    const ranOver = run({ ...benchmark, runs })
    expect(ranOver.status, ranOver.stderr).toBe(0)
    const group = recordFieldOf(recordFieldOf(parseJsonRecord(ranOver.stdout), 'groups'), 'A')
    expect(group['overTimeBudget']).toBe(2)
    const report = parseJsonRecord(
      execFileSync(process.execPath, ['scripts/ts/contracts.ts', '--report'], {
        cwd: root,
        encoding: 'utf8',
      }),
    )
    writeFileSync(
      join(directory, 'valid.json'),
      JSON.stringify({ ...report, policySha256: '0'.repeat(64) }),
    )
    const stale = run(benchmark)
    expect(stale.status).toBe(2)
    expect(stale.stderr).toContain('架构报告版本与实验条件不一致')
  })

  it('rejects incomparable workloads and incomplete four-group repetitions', () => {
    const baseline = fixture()
    const changed = baseline.runs.map((run) =>
      run.group === 'D' ? { ...run, setup: { ...run.setup, model: 'different-model' } } : run,
    )
    const mismatched = run({ ...baseline, runs: changed })
    expect(mismatched.status).toBe(2)
    expect(mismatched.stderr).toContain('实验条件不一致')

    const incomplete = run({
      ...baseline,
      runs: baseline.runs.filter(({ group }) => group !== 'C'),
    })
    expect(incomplete.status).toBe(2)
    expect(incomplete.stderr).toContain('覆盖 A/B/C/D')
  })
})
