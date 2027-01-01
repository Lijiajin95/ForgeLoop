import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { relative, resolve, sep } from 'node:path'
import { Database } from '../../packages/forgeloop/lib/records/db.js'
import { Repository } from '../../packages/forgeloop/lib/records/repository.js'
import { asRecord } from '../../packages/forgeloop/src/domain/json.ts'
import { ruleCases } from './support/architecture-rule-cases.ts'

const root = resolve(import.meta.dirname, '../..')
const pkg = resolve(root, 'packages/forgeloop')

function observedCases(report: unknown, dir: string) {
  const suites = asRecord(report)?.['testResults']
  if (!Array.isArray(suites)) throw new Error('缺少 Vitest 用例报告')
  const cases = new Map<string, string>()
  for (const suite of suites) {
    const data = asRecord(suite)
    const file = data?.['name']
    const tests = data?.['assertionResults']
    if (typeof file !== 'string' || !Array.isArray(tests)) throw new Error('报告缺少测试文件')
    const path = relative(dir, file).split(sep).join('/')
    for (const test of tests) {
      const info = asRecord(test)
      const ancestors = info?.['ancestorTitles']
      const title = info?.['title']
      if (!Array.isArray(ancestors) || typeof title !== 'string') throw new Error('报告缺少用例名')
      const key = JSON.stringify([path, [...ancestors.map(String), title].join(' > ')])
      if (cases.has(key)) throw new Error('用例身份重复 ' + key)
      cases.set(key, String(info?.['status']))
    }
  }
  return cases
}

export function bindCases(report: unknown, dir: string) {
  const observed = observedCases(report, dir)
  return ruleCases.flatMap((r) =>
    r.cases.map(({ name, path }) => {
      const state = observed.get(JSON.stringify([path, name]))
      const status =
        state === 'passed' || state === 'failed'
          ? state
          : state === 'pending' || state === 'skipped' || state === 'todo'
            ? 'skipped'
            : 'unknown'
      return {
        ruleId: r.id,
        version: r.version,
        digest: r.digest,
        testPath: path,
        caseName: name,
        status,
      }
    }),
  )
}

export function storeExecutions(
  repo: { architectureMetrics: Pick<Repository['architectureMetrics'], 'recordEvidence'> },
  result: {
    project: string
    commit: string
    cases: ReturnType<typeof bindCases>
    at: string
    reportDigest: string
  },
) {
  const { project, commit, cases, at, reportDigest } = result
  const raw = JSON.stringify({
    schemaVersion: 1,
    kind: 'vitest-rule-cases',
    project,
    commit,
    at,
    reportDigest,
    cases,
  })
  const passed = cases.filter((x) => x.status === 'passed').length
  const ratio = passed + '/' + cases.length
  repo.architectureMetrics.recordEvidence(project, { kind: 'audit', commit, raw }, at, {
    'rule-test-execution': {
      source: 'Vitest @ ' + commit,
      status: cases.some((x) => x.status === 'failed')
        ? 'fail'
        : passed === cases.length
          ? 'pass'
          : 'partial',
      summary: ['命名规则用例通过 ' + ratio, 'Named rule cases passed ' + ratio],
    },
  })
}

function verifyHead(commit: string) {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  if (git('rev-parse', 'HEAD') !== commit || git('status', '--porcelain') !== '')
    throw new Error('只允许在干净的当前提交执行')
}

export function runRuleTests(file: string, project: string, commit: string) {
  verifyHead(commit)
  const tests = ruleCases.flatMap((r) => r.cases)
  const names = tests.map((t) =>
    t.name
      .split(' > ')
      .join(' ')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  )
  const args = [
    resolve(root, 'node_modules/vitest/vitest.mjs'),
    'run',
    '--maxWorkers=2',
    '--reporter=json',
    '--testNamePattern',
    '^(?:' + names.join('|') + ')$',
    ...new Set(tests.map((t) => t.path)),
  ]
  const run = spawnSync(process.execPath, args, {
    cwd: pkg,
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 16 * 1024 * 1024,
  })
  if (run.error || run.status === null || !run.stdout) throw new Error('Vitest 未生成可核对报告')
  const report: unknown = JSON.parse(run.stdout)
  const cases = bindCases(report, pkg)
  if (
    (run.status !== 0 || asRecord(report)?.['success'] !== true) &&
    !cases.some((x) => x.status === 'failed')
  )
    throw new Error('Vitest 执行异常，拒绝登记')
  verifyHead(commit)
  const db = Database.open(file)
  try {
    storeExecutions(new Repository(db), {
      project,
      commit,
      cases,
      at: new Date().toISOString(),
      reportDigest: createHash('sha256').update(run.stdout).digest('hex'),
    })
  } finally {
    db.close()
  }
  return cases
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const [file, project, commit] = process.argv.slice(2)
  if (
    file === undefined ||
    project === undefined ||
    commit === undefined ||
    !/^[-a-zA-Z0-9_]+$/.test(project)
  )
    throw new Error(
      '用法：node scripts/ts/architecture-rule-tests.ts <SQLite> <project> <HEAD SHA>',
    )
  const cases = runRuleTests(file, project, commit)
  for (const t of cases) console.log(t.status, t.ruleId, t.testPath, t.caseName)
  if (cases.some((x) => x.status !== 'passed')) process.exitCode = 1
}
