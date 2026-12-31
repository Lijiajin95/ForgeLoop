import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { inspectCommittedSources } from './architecture-commits.ts'
import { Database } from '../../packages/forgeloop/lib/records/db.js'
import { Repository } from '../../packages/forgeloop/lib/records/repository.js'
import { medianOfSorted } from '../../packages/forgeloop/src/domain/order-statistics.ts'
import { architectureCommitSha } from '../../packages/forgeloop/src/records/architecture-metrics.ts'

const component = 'packages/forgeloop/src/domain/architecture-reachability.ts'
const substitute = 'scripts/ts/support/architecture-queue.ts'
const root = resolve(import.meta.dirname, '../..')
type Graph = readonly { readonly path: string; readonly dependsOn: readonly string[] }[]
interface Experiment {
  database: string
  project: string
  commit: string
  baseline: string
  alternate: string
  graph: Graph
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function graphOracle(graph: Graph) {
  const inputs = new Map(graph.map((node) => [node.path, node.dependsOn]))
  if (
    !inputs.size ||
    inputs.size !== graph.length ||
    graph.some((node) => node.dependsOn.some((child) => !inputs.has(child)))
  )
    throw new Error('依赖图为空、重复或不完整')
  const results = new Map<string, Set<string>>()
  for (const seed of inputs.keys()) {
    const seen = new Set<string>()
    const stack = [seed]
    while (stack.length) {
      const current = stack.pop()
      if (current === undefined || seen.has(current)) continue
      seen.add(current)
      for (const dependency of inputs.get(current) ?? []) stack.push(dependency)
    }
    results.set(seed, seen)
  }
  return { inputs, results }
}

function declaration(source: string) {
  const generated = ts.transpileDeclaration(source, {
    compilerOptions: { target: ts.ScriptTarget.ESNext },
    reportDiagnostics: true,
  })
  if ((generated.diagnostics?.length ?? 0) > 0) throw new Error('无法生成可比较的公开契约')
  return generated.outputText.trim()
}

function isTraversal(
  value: unknown,
): value is (seeds: readonly string[], graph: ReadonlyMap<string, readonly string[]>) => unknown {
  return typeof value === 'function'
}

async function accepts(path: string, oracle: ReturnType<typeof graphOracle>) {
  const source = readFileSync(path, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  }).outputText
  writeFileSync(path + '.mjs', output)
  const mod: unknown = await import(pathToFileURL(path + '.mjs').href)
  if (
    typeof mod !== 'object' ||
    mod === null ||
    !('reachablePaths' in mod) ||
    !isTraversal(mod.reachablePaths)
  )
    return false
  const run = mod.reachablePaths
  const fixture = new Map([
    ['a', ['a', 'b', 'b']],
    ['b', ['a']],
    ['c', []],
  ])
  if (!isDeepStrictEqual(run([], fixture), new Set())) return false
  if (!isDeepStrictEqual(run(['a', 'c', 'd', 'a'], fixture), new Set(['a', 'b', 'c', 'd'])))
    return false
  const inputs = structuredClone(oracle.inputs)
  for (const [seed, expected] of oracle.results) {
    if (!isDeepStrictEqual(run([seed], inputs), expected)) return false
  }
  return isDeepStrictEqual(inputs, oracle.inputs)
}

function countChanges(before: string, after: string) {
  const result = spawnSync(
    'git',
    ['diff', '--no-index', '--no-ext-diff', '--numstat', '--', before, after],
    { encoding: 'utf8' },
  )
  if (result.status !== 1) throw new Error('无法核对替换差异')
  const rows = result.stdout.trim().split('\n')
  const [added, deleted] = rows[0]?.split('\t').map(Number) ?? []
  if (added === undefined || deleted === undefined || !Number.isInteger(added + deleted))
    throw new Error('替换代码行数不可用')
  return { components: rows.length, added, deleted, lines: added + deleted }
}

async function compareImplementations(dir: string, input: Experiment) {
  const { baseline, alternate, graph } = input
  if (baseline === alternate) throw new Error('基准与替换实现相同')
  const oracle = graphOracle(graph)
  const original = join(dir, 'original.ts')
  const replacement = join(dir, 'alternative.ts')
  writeFileSync(original, baseline)
  writeFileSync(replacement, alternate)
  const changes = countChanges(original, replacement)
  const contract = declaration(baseline)
  const candidateContract = declaration(alternate)
  const contracts = Number(contract !== candidateContract)
  if (!(await accepts(original, oracle))) throw new Error('基准实现未通过固定验收')
  const trials = []
  const from = new Date().toISOString()
  for (let i = 1; i <= 5; i++) {
    const target = join(dir, 'trial-' + i + '.ts')
    copyFileSync(original, target)
    const started = performance.now()
    copyFileSync(replacement, target)
    const swapped = readFileSync(target, 'utf8')
    const swapMs = performance.now() - started
    const passed = swapped === alternate && contracts === 0 && (await accepts(target, oracle))
    const elapsedMs = performance.now() - started
    trials.push({ id: String(i), at: new Date().toISOString(), swapMs, elapsedMs, passed })
  }
  const medianMs = medianOfSorted(trials.map((x) => x.elapsedMs).sort((a, b) => a - b))
  if (medianMs === null) throw new Error('无替换样本')
  return {
    schemaVersion: 1,
    commit: input.commit,
    component,
    substitute,
    baselineSha256: digest(baseline),
    replacementSha256: digest(alternate),
    contractSha256: digest(contract),
    replacementContractSha256: digest(candidateContract),
    graphSha256: digest(JSON.stringify(graph)),
    modules: graph.length,
    reachablePairs: [...oracle.results.values()].reduce((sum, x) => sum + x.size, 0),
    runtime: process.version,
    platform: process.platform,
    arch: process.arch,
    ...changes,
    contracts,
    trials,
    passed: trials.filter((x) => x.passed).length,
    medianMs,
    from,
    to: new Date().toISOString(),
  }
}

type Report = Awaited<ReturnType<typeof compareImplementations>>

function publish(repo: Repository, project: string, report: Report) {
  const { commit, from, to, components, contracts, lines, passed, trials, medianMs } = report
  const source = 'ForgeLoop / architecture-replacement / ' + commit
  const duration = medianMs.toFixed(2)
  const ratio = passed + '/' + trials.length
  repo.architectureObservations.record(project, {
    metric: 'replacement-cost',
    commit,
    from,
    to,
    cohort: '依赖可达性计算 / 显式队列替换 / 固定源码图验收',
    source: { kind: 'scenario', ref: source },
    completeness: 'partial',
    samples: trials.map((t) => ({
      id: t.id,
      at: t.at,
      values: {
        components,
        contracts,
        lines,
        elapsedMs: t.elapsedMs,
        attempted: 1,
        passed: Number(t.passed),
      },
    })),
  })
  repo.architectureMetrics.recordEvidence(
    project,
    { kind: 'audit', commit, raw: JSON.stringify(report) },
    to,
    {
      'replacement-cost': {
        source,
        status: passed === trials.length ? 'pass' : 'fail',
        summary: [
          '依赖可达性模块替换 · ' +
            ratio +
            ' 通过 · ' +
            components +
            ' 个组件 · ' +
            contracts +
            ' 项契约变化 · 增删 ' +
            lines +
            ' 行 · 替换及验收中位数 ' +
            duration +
            ' ms。仅计自动演练，不含研发工时。',
          'Reachability replacement · ' +
            ratio +
            ' passed · ' +
            components +
            ' component · ' +
            contracts +
            ' changed contracts · ' +
            lines +
            ' changed lines · median swap and acceptance ' +
            duration +
            ' ms. Engineering time excluded.',
        ],
      },
    },
  )
}

export async function executeReplacement(input: Experiment) {
  if (!architectureCommitSha(input.commit) || !/^[-A-Za-z0-9_]+$/.test(input.project))
    throw new Error('提交或项目无效')
  const dir = mkdtempSync(join(tmpdir(), 'forgeloop-replace-'))
  try {
    const report = await compareImplementations(dir, input)
    const db = Database.open(input.database)
    try {
      const repo = new Repository(db)
      db.transaction(() => publish(repo, input.project, report))
    } finally {
      db.close()
    }
    return report
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function runReplacement(database: string, project: string, commit: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
  if (git('rev-parse', 'HEAD').trim() !== commit || git('status', '--porcelain').trim())
    throw new Error('仅可演练当前干净提交')
  const { graph } = inspectCommittedSources(root, commit, commit)
  return executeReplacement({
    database,
    project,
    commit,
    graph,
    baseline: git('show', commit + ':' + component),
    alternate: git('show', commit + ':' + substitute),
  })
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const [database, project, commit] = process.argv.slice(2)
  if (database === undefined || database === '' || project === undefined || commit === undefined)
    throw new Error(
      '用法：node scripts/ts/architecture-replacement.ts <SQLite> <project> <HEAD SHA>',
    )
  const report = await runReplacement(database, project, commit)
  console.log(report)
  if (report.passed !== report.trials.length) process.exitCode = 1
}
