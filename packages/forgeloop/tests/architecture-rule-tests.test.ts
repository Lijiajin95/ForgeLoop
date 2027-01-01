import { expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { Database } from '../src/records/db.js'
import { Repository } from '../src/records/repository.js'
import { libraryStamp } from '../src/records/architecture-mainline.js'
import { analyzeSemanticMapping } from '../src/domain/architecture-semantic-mapping.js'
import { measureFileComplexity } from '../../../scripts/ts/support/architecture-complexity.ts'
import {
  recordedRuleTests,
  ruleCases,
} from '../../../scripts/ts/support/architecture-rule-cases.ts'
import {
  bindCases,
  storeExecutions,
  runRuleTests,
} from '../../../scripts/ts/architecture-rule-tests.ts'

const commit = 'd'.repeat(40)
const project = 'example'
const pkg = '/tmp/demo'
const first = ruleCases.find((r) => r.id === 'rules.delivery-metrics')
if (!first) throw new Error('missing delivery')
const proof = {
  from: { kind: 'rule', id: first.id },
  to: { kind: 'file', path: 'src/a.ts' },
  basis: 'confirmed-formal',
  declaredIn: { entryId: first.id, version: 1 },
  evidence: ['digest:' + first.digest],
} as const

function results(status: string) {
  return {
    testResults: [
      {
        name: join(pkg, 'tests/delivery-metrics.test.ts'),
        assertionResults: [
          {
            ancestorTitles: ['delivery metrics domain'],
            title:
              'groups by acceptance date and keeps failed, blocked and cancelled requirements in the denominator',
            status,
          },
          {
            ancestorTitles: ['delivery metrics domain'],
            title:
              'does not count a delivery bound to an older requirement version or one after the cutoff',
            status: 'pending',
          },
        ],
      },
    ],
  }
}

it('matches exact test cases in the right file, without counting skips or guessing from a shared implementation', () => {
  const data = results('passed')
  const bound = bindCases(data, pkg)
  expect(bound.filter((r) => r.status === 'passed')).toMatchObject([{ ruleId: first.id }])
  expect(bound.filter((r) => r.status === 'skipped')).toHaveLength(1)
  expect(
    bound
      .filter((r) => r.ruleId === 'rules.human-intervention-interval')
      .every((r) => r.status === 'unknown'),
  ).toBe(true)
  expect(bindCases(results('failed'), pkg).filter((r) => r.status === 'failed')).toHaveLength(1)
  expect(bindCases(results('passed'), '/unrelated').some((r) => r.status === 'passed')).toBe(false)
  expect(() => bindCases({ testResults: [...data.testResults, ...data.testResults] }, pkg)).toThrow(
    /重复/,
  )
  expect(() => bindCases({}, pkg)).toThrow(/报告/)
})

it('binds SQLite proof to project, SHA, confirmed version and digest and invalidates only the matching commit', () => {
  const root = mkdtempSync(join(tmpdir(), 'rule-proof-'))
  const file = join(root, 'projects', project, 'records.sqlite')
  const db = Database.open(file)
  try {
    const repo = new Repository(db)
    const at = '2026-12-01T00:00:00Z'
    const previous = libraryStamp(db.handle, project)
    const rows = bindCases(results('passed'), pkg)
    const read = (sha = commit, links: readonly (typeof proof)[] = [proof]) =>
      recordedRuleTests(root, project, sha, links)
    expect(read()).toEqual([])
    storeExecutions(repo, { project, commit, cases: rows, at, reportDigest: 'e'.repeat(64) })
    const next = libraryStamp(db.handle, project)
    expect(next.all).not.toBe(previous.all)
    expect(next.at(at, commit)).not.toBe(previous.at(at, commit))
    expect(next.at(at, 'a'.repeat(40))).toBe(previous.at(at, 'a'.repeat(40)))
    expect(read().map((t) => t.status)).toEqual(['passed', 'skipped'])
    expect(read()[0]?.caseName).toContain('keeps failed, blocked')
    expect(read('b'.repeat(40))).toEqual([])
    expect(read(commit, [])).toEqual([])
    expect(
      recordedRuleTests(root, project, commit, [{ ...proof, evidence: ['digest:other'] }]),
    ).toEqual([])
    expect(
      recordedRuleTests(root, project, commit, [
        { ...proof, declaredIn: { entryId: first.id, version: 2 } },
      ]),
    ).toEqual([])
    expect(recordedRuleTests(root, 'other', commit, [proof])).toEqual([])
    db.handle.exec("update architecture_measurement_sources set payload_json='{}'")
    expect(read()).toEqual([])
    expect(() => runRuleTests(file, project, commit)).toThrow(/提交/)
  } finally {
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('does not label missing, failed or skipped cases as passing coverage and keeps cases distinct', () => {
  const run = (status: 'passed' | 'skipped' | 'failed' | 'unknown') =>
    analyzeSemanticMapping({
      library: [
        { id: first.id, status: 'confirmed', versions: [{ version: 1, status: 'confirmed' }] },
      ],
      productionFiles: ['src/a.ts'],
      mappings: [proof],
      tests: ['b', 'a', 'a'].map((caseName) => ({
        testPath: 'tests/one.test.ts',
        caseName,
        observedAt: '2026-12-01T00:00:00Z',
        covers: [proof.from],
        status,
      })),
    })
  for (const state of ['failed', 'skipped', 'unknown'] as const) {
    const value = run(state)
    expect(value.formal.summary.ruleTestCoverageRatio.value).toBe(0)
    expect(value.gaps.rulesWithoutTestCoverage).toEqual([first.id])
  }
  const passed = run('passed')
  expect(passed.formal.summary.ruleTestCoverageRatio).toMatchObject({
    numerator: 1,
    denominator: 1,
  })
  expect(passed.mappings.testCoverage.map((c) => c.caseName)).toEqual(['a', 'b'])
})

it('keeps the semantic section below the project god-function trigger', () => {
  const path = 'packages/forgeloop/src/client/parts/architecture-p1.ts'
  const src = readFileSync(
    new URL('../src/client/parts/architecture-p1.ts', import.meta.url),
    'utf8',
  )
  const fn = measureFileComplexity(path, src).functions.find((f) => f.name === 'semanticSection')
  expect(fn?.cyclomaticComplexity).toBeLessThan(15)
  expect(fn?.sloc).toBeLessThan(80)
})
