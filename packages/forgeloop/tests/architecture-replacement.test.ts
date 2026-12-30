import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { executeReplacement, runReplacement } from '../../../scripts/ts/architecture-replacement.ts'

const baseline = readFileSync(
  new URL('../src/domain/architecture-reachability.ts', import.meta.url),
  'utf8',
)
const alternate = readFileSync(
  new URL('../../../scripts/ts/support/architecture-queue.ts', import.meta.url),
  'utf8',
)
const graph = [
  { path: 'a', dependsOn: ['b', 'c'] },
  { path: 'b', dependsOn: ['a'] },
  { path: 'c', dependsOn: [] },
  { path: 'd', dependsOn: [] },
]
const sha = 'd'.repeat(40)
const scratch: string[] = []
function open() {
  const root = mkdtempSync(join(tmpdir(), 'forge-replacement-test-'))
  scratch.push(root)
  const database = join(root, 'records.sqlite')
  return { database, repo: new Repository(Database.open(database)) }
}
afterEach(() => {
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('records real source churn and fixed acceptance as both a scenario and evidence on the measured SHA', async () => {
  const { repo, database } = open()
  try {
    const report = await executeReplacement({
      database,
      project: 'demo',
      commit: sha,
      baseline,
      alternate,
      graph,
    })
    expect(report).toMatchObject({
      commit: sha,
      modules: 4,
      reachablePairs: 8,
      contracts: 0,
      components: 1,
      passed: 5,
    })
    expect(report.lines).toBeGreaterThan(0)
    expect(report.trials).toHaveLength(5)
    for (const trial of report.trials) {
      expect(trial.swapMs).toBeGreaterThanOrEqual(0)
      expect(trial.elapsedMs).toBeGreaterThanOrEqual(trial.swapMs)
      expect(trial.passed).toBe(true)
    }
    const rows = repo.architectureObservations.read('demo', {
      commit: sha,
      from: null,
      to: new Date().toISOString(),
    })
    const measured = rows.find((row) => row.key === 'replacement-cost')
    expect(measured).toMatchObject({
      commit: sha,
      samples: 5,
      scope: 'scenario',
      completeness: 'partial',
    })
    expect(measured?.values.map((row) => row.value)).toEqual([
      1,
      0,
      report.lines,
      report.medianMs,
      1,
    ])
    const evidence = repo.libraryStore.db
      .prepare(
        "select e.commit_sha as sha, json_extract(e.payload_json,'$.status') as state,json_extract(s.payload_json,'$.passed') as n from architecture_metric_evidence e join architecture_measurement_sources s on s.project=e.project and s.sha256=e.source_sha256 where e.metric_key='replacement-cost'",
      )
      .all()
    expect(evidence).toEqual([{ sha, state: 'pass', n: 5 }])
  } finally {
    repo.close()
  }
})

it('keeps contract drift and incorrect reachability as failed trials', async () => {
  const { repo, database } = open()
  try {
    const inputs = { database, project: 'demo', commit: sha, baseline, graph }
    const incompatible = await executeReplacement({
      ...inputs,
      alternate: alternate + '\nexport const changed = 1\n',
    })
    expect(incompatible).toMatchObject({ contracts: 1, passed: 0 })
    const wrong = baseline.replace('return reached', 'return new Set(seeds)')
    const broken = await executeReplacement({ ...inputs, alternate: wrong })
    expect(broken).toMatchObject({ contracts: 0, passed: 0 })
    expect(
      repo.libraryStore.db
        .prepare(
          "select json_extract(payload_json,'$.status') as status from architecture_metric_evidence where commit_sha=?",
        )
        .get(sha),
    ).toEqual({ status: 'fail' })
    await expect(executeReplacement({ ...inputs, baseline: wrong, alternate })).rejects.toThrow(
      /基准/,
    )
    await expect(executeReplacement({ ...inputs, alternate: baseline })).rejects.toThrow(/相同/)
    await expect(executeReplacement({ ...inputs, graph: [], alternate })).rejects.toThrow(/依赖图/)
  } finally {
    repo.close()
  }
})

it('rejects a different commit before executing a trial or accepting evidence', async () => {
  const { repo, database } = open()
  try {
    await expect(runReplacement(database, 'demo', sha)).rejects.toThrow(/提交/)
    expect(
      repo.libraryStore.db.prepare('select count(*) as n from architecture_metric_evidence').get(),
    ).toEqual({ n: 0 })
  } finally {
    repo.close()
  }
})

it('rolls back the scenario if the evidence write fails', async () => {
  const { repo, database } = open()
  try {
    repo.libraryStore.db.handle.exec(
      "CREATE TRIGGER stop_case BEFORE INSERT ON architecture_metric_evidence BEGIN SELECT RAISE(ABORT,'test write failure');END",
    )
    await expect(
      executeReplacement({ database, project: 'demo', commit: sha, baseline, alternate, graph }),
    ).rejects.toThrow(/test write failure/)
    expect(
      repo.libraryStore.db
        .prepare('select count(*) as n from architecture_observation_batches')
        .get(),
    ).toEqual({ n: 0 })
  } finally {
    repo.close()
  }
})
