#!/usr/bin/env node
/**
 * 汇总独立评测记录：node scripts/ts/architecture-experiment.ts <实验清单.json>
 * 清单的 tasks 为固定任务序列；runs 各自记录组别、重复轮、实际 setup 与 rounds。
 * firstCandidate / retained 指向清单相对目录内的架构报告。未取得的观测用 null。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { compareArchitectureReports } from './support/architecture-history.ts'
import {
  arrayFieldOf,
  parseJsonRecord,
  recordFieldOf,
  recordOf,
  requireValue,
  stringFieldOf,
} from './support/runtime.ts'

const groups = ['A', 'B', 'C', 'D'] as const
type Group = (typeof groups)[number]

function groupOf(value: string): Group {
  const group = groups.find((item) => item === value)
  if (!group) throw new Error('实验组必须是 A/B/C/D：' + value)
  return group
}

function integer(value: unknown, label: string, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new Error(label + ' 必须是大于等于 ' + min + ' 的整数')
  }
  return value
}

function textAt(record: Record<string, unknown>, label: string): string {
  const value = stringFieldOf(record, label)
  if (value.trim() === '') throw new Error(label + ' 不能为空')
  return value
}

function identity(
  record: Record<string, unknown>,
  key: string,
  pattern = /^[a-f0-9]{64}$/,
): string {
  const value = textAt(record, key)
  if (!pattern.test(value)) throw new Error(key + ' 的摘要格式不合规')
  return value
}

function setupOf(run: Record<string, unknown>) {
  const setup = recordFieldOf(run, 'setup')
  return {
    startCommit: identity(setup, 'startCommit', /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    model: textAt(setup, 'model'),
    dshVersion: textAt(setup, 'dshVersion'),
    taskSequenceSha256: identity(setup, 'taskSequenceSha256'),
    functionalSuiteSha256: identity(setup, 'functionalSuiteSha256'),
    policySha256: identity(setup, 'policySha256'),
    checkerSha256: identity(setup, 'checkerSha256'),
    timeBudgetMs: integer(setup['timeBudgetMs'], 'timeBudgetMs', 1),
    tokenBudget: integer(setup['tokenBudget'], 'tokenBudget', 1),
  }
}

function findViolations(input: {
  path: unknown
  label: string
  directory: string
  setup: ReturnType<typeof setupOf>
}): number | null {
  if (input.path === null) return null
  if (typeof input.path !== 'string' || input.path === '') {
    throw new Error(input.label + ' 必须是架构报告路径或 null')
  }
  const report = parseJsonRecord(readFileSync(resolve(input.directory, input.path), 'utf8'))
  const validated = compareArchitectureReports(report, report)
  if (
    report['checkerSha256'] !== input.setup.checkerSha256 ||
    report['policySha256'] !== input.setup.policySha256
  ) {
    throw new Error('架构报告版本与实验条件不一致：' + input.path)
  }
  return validated.status === 'compared' ? validated.violations.persistent.length : null
}

function observation(value: unknown, label: string): number | null {
  return value === null ? null : integer(value, label, 0)
}

function roundOf(raw: unknown, directory: string, setup: ReturnType<typeof setupOf>) {
  const round = recordOf(raw, '实验轮次')
  const outcome = textAt(round, 'outcome')
  if (!['delivered', 'blocked', 'not-produced', 'dependency-blocked'].includes(outcome)) {
    throw new Error('未知轮次结果：' + outcome)
  }
  return {
    taskId: textAt(round, 'taskId'),
    at: round['at'],
    produced: typeof round['firstCandidate'] === 'string',
    outcome,
    firstCandidate: findViolations({
      path: round['firstCandidate'],
      label: 'firstCandidate',
      directory,
      setup,
    }),
    retained: findViolations({ path: round['retained'], label: 'retained', directory, setup }),
    elapsedMs: observation(round['elapsedMs'], 'elapsedMs'),
    tokens: observation(round['tokens'], 'tokens'),
    interventions: observation(round['interventions'], 'interventions'),
  }
}

function totals(values: readonly (number | null)[]) {
  const known = values.filter((value): value is number => value !== null)
  return {
    observedTotal: known.reduce((sum, value) => sum + value, 0),
    missing: values.length - known.length,
  }
}

function summarize(
  rounds: readonly ReturnType<typeof roundOf>[],
  setup: ReturnType<typeof setupOf>,
) {
  const first = rounds.map((round) => round.firstCandidate)
  const retainedReadings = rounds.map((round) => round.retained)
  const retained = totals(retainedReadings)
  const elapsed = rounds.map((round) => round.elapsedMs)
  const tokens = rounds.map((round) => round.tokens)
  return {
    rounds: rounds.length,
    delivered: rounds.filter((round) => round.outcome === 'delivered').length,
    blocked: rounds.filter((round) => round.outcome === 'blocked').length,
    dependencyBlocked: rounds.filter((round) => round.outcome === 'dependency-blocked').length,
    notProduced: rounds.filter((round) => round.outcome === 'not-produced').length,
    firstCandidate: {
      observed: first.filter((value) => value !== null).length,
      withViolations: first.filter((value) => value !== null && value > 0).length,
      missing: first.filter((value) => value === null).length,
    },
    retained: {
      observed: rounds.length - retained.missing,
      violationRounds: retainedReadings.filter((value) => value !== null && value > 0).length,
      violationCount: retained.observedTotal,
      missing: retained.missing,
    },
    elapsedMs: totals(elapsed),
    tokens: totals(tokens),
    interventions: totals(rounds.map((round) => round.interventions)),
    overTimeBudget: elapsed.filter((value) => value !== null && value > setup.timeBudgetMs).length,
    overTokenBudget: tokens.filter((value) => value !== null && value > setup.tokenBudget).length,
  }
}

function matchesTasks(rounds: readonly { taskId: string }[], tasks: readonly unknown[]): boolean {
  return (
    rounds.length === tasks.length && rounds.every(({ taskId }, index) => taskId === tasks[index])
  )
}

type MeasuredRun = {
  group: Group
  repetition: number
  rounds: readonly ReturnType<typeof roundOf>[]
}

function sampleValues(
  round: ReturnType<typeof roundOf>,
): Readonly<Record<string, Record<string, number | null>>> {
  const delivered = Number(round.outcome === 'delivered')
  return {
    'first-candidate-violations': {
      produced: Number(round.produced),
      round: 1,
      violated: round.firstCandidate === null ? null : Number(round.firstCandidate > 0),
      assessed: round.firstCandidate === null ? null : 1,
    },
    'retained-violations': {
      violated: round.retained === null ? null : Number(round.retained > 0),
      assessed: round.retained === null ? null : 1,
      violations: round.retained,
    },
    'delivery-outcomes': {
      round: 1,
      delivered,
      blocked: Number(round.outcome === 'blocked'),
      dependencyBlocked: Number(round.outcome === 'dependency-blocked'),
      notProduced: Number(round.outcome === 'not-produced'),
    },
    'experiment-cost': {
      elapsedMs: round.elapsedMs,
      tokens: round.tokens,
      interventions: round.interventions,
      delivered,
    },
  }
}

function evidenceExport(
  path: string,
  setup: ReturnType<typeof setupOf>,
  runs: readonly MeasuredRun[],
) {
  const source = resolve(path)
  const digest = createHash('sha256').update(readFileSync(source)).digest('hex')
  const observations = groups.flatMap((group) => {
    const samples = runs
      .filter((run) => run.group === group)
      .flatMap(({ repetition, rounds }) =>
        rounds.map((round) => {
          const parsed = typeof round.at === 'string' ? Date.parse(round.at) : NaN
          if (!Number.isFinite(parsed)) throw new Error('实验观察导入需要原始轮次的 at 时间')
          return {
            id: String(repetition) + '/' + round.taskId,
            at: new Date(parsed).toISOString(),
            values: sampleValues(round),
          }
        }),
      )
    const dates = samples.map(({ at }) => at).sort()
    return Object.keys(samples[0]?.values ?? {}).map((metric) => ({
      metric,
      cohort: digest.slice(0, 12) + ' / ' + group,
      commit: setup.startCommit,
      from: dates[0],
      to: dates.at(-1),
      source: { kind: 'experiment', ref: source + '#' + digest },
      completeness: 'complete',
      samples: samples.map(({ id, at, values }) => ({ id, at, values: values[metric] })),
    }))
  })
  return { schemaVersion: 1, observations }
}

function experimentOf(path: string) {
  const directory = dirname(resolve(path))
  const manifest = parseJsonRecord(readFileSync(path, 'utf8'), '实验清单')
  if (manifest['schemaVersion'] !== 1) throw new Error('不支持的实验清单版本')
  const tasks = arrayFieldOf(manifest, 'tasks')
  if (tasks.length === 0 || new Set(tasks).size !== tasks.length)
    throw new Error('任务序列为空或有重复')
  const records = arrayFieldOf(manifest, 'runs').map((value) => recordOf(value, '实验运行'))
  const setup = setupOf(requireValue(records[0], '实验运行'))
  const expected = JSON.stringify(setup)
  const repetitions = new Map<number, Set<Group>>()
  const runs = records.map((record) => {
    const group = groupOf(textAt(record, 'group'))
    const repetition = integer(record['repetition'], 'repetition', 1)
    if (JSON.stringify(setupOf(record)) !== expected) throw new Error('实验条件不一致')
    const present = repetitions.get(repetition) ?? new Set<Group>()
    if (present.has(group)) throw new Error('同一重复轮有重复实验组')
    present.add(group)
    repetitions.set(repetition, present)
    const rounds = arrayFieldOf(record, 'rounds').map((round) => roundOf(round, directory, setup))
    if (!matchesTasks(rounds, tasks)) throw new Error('实验任务顺序不一致或轮次缺失')
    return { group, repetition, rounds }
  })
  if ([...repetitions.values()].some((present) => present.size !== groups.length)) {
    throw new Error('每个重复轮必须覆盖 A/B/C/D')
  }
  if (process.argv.includes('--observations')) return evidenceExport(path, setup, runs)
  return {
    kind: 'architecture-experiment',
    schemaVersion: 1,
    setup,
    tasks,
    repetitions: repetitions.size,
    runs: runs.map(({ group, repetition, rounds }) => ({
      group,
      repetition,
      ...summarize(rounds, setup),
    })),
    groups: Object.fromEntries(
      groups.map((group) => {
        const rounds = runs.filter((run) => run.group === group).flatMap((run) => run.rounds)
        return [group, summarize(rounds, setup)]
      }),
    ),
  }
}

try {
  const path = requireValue(process.argv[2], '实验清单路径')
  console.log(JSON.stringify(experimentOf(path), null, 2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 2
}
