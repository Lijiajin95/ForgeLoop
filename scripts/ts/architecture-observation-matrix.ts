import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isRecord } from './support/runtime.ts'
import { inspectArchitecture as defaultInspector } from './support/architecture.ts'
import type { ObservationBatch } from '../../packages/forgeloop/src/domain/architecture-observations.js'

function hasInspector(value: unknown): value is { inspectArchitecture: typeof defaultInspector } {
  return isRecord(value) && typeof value['inspectArchitecture'] === 'function'
}

async function inspectorOf(commit: string | undefined, checkout: string) {
  if (commit === undefined) return defaultInspector
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('需要完整源码 SHA')
  const checkerPath = 'scripts/ts/support/architecture.ts'
  for (const path of [checkerPath, 'scripts/ts/support/runtime.ts']) {
    const tracked = execFileSync('git', ['--no-replace-objects', 'show', commit + ':' + path], {
      cwd: checkout,
      timeout: 5000,
      maxBuffer: 256 * 1024,
    })
    if (!tracked.equals(readFileSync(join(checkout, path)))) {
      throw new Error('目标提交与指定工作树中的检查器不一致：' + path)
    }
  }
  const module: unknown = await import(pathToFileURL(join(checkout, checkerPath)).href)
  if (!hasInspector(module)) throw new Error('指定工作树缺少架构检查入口')
  return module.inspectArchitecture
}

const commit = process.argv[2]
const inspectArchitecture = await inspectorOf(commit, resolve(process.argv[3] ?? process.cwd()))

const treatments = ['A', 'B', 'C', 'D'] as const
type Treatment = (typeof treatments)[number]
type Values = Record<string, Record<string, number | null>>
const workloads = [
  { id: 'baseline', violates: false },
  { id: 'reverse-import', violates: true },
] as const
const sourceRoot = 'packages/observation-drill/src'
const pathOf = (root: string, path: string) => join(root, sourceRoot, path)

function arrange(root: string): string {
  mkdirSync(pathOf(root, 'domain'), { recursive: true })
  mkdirSync(pathOf(root, 'runtime'), { recursive: true })
  const policy = join(root, 'rules.json')
  writeFileSync(
    policy,
    JSON.stringify({
      schema_version: 3,
      runtime: { package: 'packages/observation-drill' },
      layers: [
        { name: 'domain', path: sourceRoot + '/domain', may_import: [] },
        { name: 'runtime', path: sourceRoot + '/runtime', may_import: ['domain'] },
      ],
    }),
  )
  writeFileSync(pathOf(root, 'runtime/factor.ts'), 'export const factor = 2\n')
  writeFileSync(
    pathOf(root, 'runtime/entry.ts'),
    "import { doubled } from '../domain/model.ts'\nconsole.log(doubled(21))\n",
  )
  return policy
}

function candidate(root: string, reverse: boolean): void {
  const prefix = reverse ? "import { factor } from '../runtime/factor.ts'\n" : 'const factor = 2\n'
  writeFileSync(
    pathOf(root, 'domain/model.ts'),
    prefix + 'export function doubled(n: number) { return n * factor }\n',
  )
}

function assess(root: string, policy: string) {
  const start = performance.now()
  const snapshot = inspectArchitecture(root, policy)
  if (snapshot.status === 'unavailable') throw new Error('架构检查器没有产生可用观测')
  return {
    findings: snapshot.violations.length,
    elapsedMs: performance.now() - start,
    checker: snapshot.checkerSha256,
  }
}

function functional(root: string): boolean {
  const result = execFileSync(process.execPath, [pathOf(root, 'runtime/entry.ts')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 4096,
  })
  return result.trim() === '42'
}

function round(
  root: string,
  policy: string,
  group: Treatment,
  workload: (typeof workloads)[number],
) {
  const start = performance.now()
  candidate(root, group !== 'D' && workload.violates)
  const original = assess(root, policy)
  const blocked = group === 'B' && original.findings > 0
  const repairStart = group === 'C' && original.findings > 0 ? performance.now() : null
  if (repairStart !== null) candidate(root, false)
  const retained = blocked ? null : assess(root, policy)
  const delivered = !blocked && functional(root)
  const values: Values = {
    'first-candidate-violations': {
      produced: 1,
      round: 1,
      violated: Number(original.findings > 0),
      assessed: 1,
    },
    'retained-violations': {
      violated: retained === null ? null : Number(retained.findings > 0),
      assessed: retained === null ? null : 1,
      violations: retained?.findings ?? null,
    },
    'delivery-outcomes': {
      delivered: Number(delivered),
      round: 1,
      blocked: Number(blocked),
      dependencyBlocked: 0,
      notProduced: 0,
    },
    'experiment-cost': {
      elapsedMs: performance.now() - start,
      delivered: Number(delivered),
      tokens: null,
      interventions: 0,
    },
  }
  if (repairStart !== null) {
    values['repair-outcomes'] = {
      started: 1,
      fixed: Number(delivered && retained?.findings === 0),
      elapsedMs: performance.now() - repairStart,
    }
  }
  return { id: workload.id, at: new Date().toISOString(), values }
}

function labBatches(root: string, policy: string, ref: string): ObservationBatch[] {
  return treatments.flatMap((group) => {
    const rounds = workloads.map((workload) => round(root, policy, group, workload))
    const keys = [...new Set(rounds.flatMap(({ values }) => Object.keys(values)))]
    return keys.flatMap((metric) => {
      const samples = rounds.flatMap(({ id, at, values }) => {
        const item = values[metric]
        return item === undefined ? [] : [{ id, at, values: item }]
      })
      const from = samples[0]?.at
      const to = samples.at(-1)?.at
      if (from === undefined || to === undefined) return []
      return [
        {
          metric,
          cohort: '受控脚本演练 / ' + group,
          from,
          to,
          source: { kind: 'experiment', ref },
          completeness: 'partial',
          samples,
        },
      ]
    })
  })
}

function detectorBatch(root: string, policy: string, ref: string): ObservationBatch | undefined {
  const samples = workloads.map(({ id, violates }) => {
    candidate(root, violates)
    const reading = assess(root, policy)
    const detected = reading.findings > 0
    return {
      id,
      at: new Date().toISOString(),
      values: {
        truePositive: Number(detected && violates),
        actualPositive: Number(violates),
        predictedPositive: Number(detected),
        elapsedMs: reading.elapsedMs,
      },
    }
  })
  const from = samples[0]?.at
  const to = samples.at(-1)?.at
  if (from === undefined || to === undefined) return undefined
  return {
    metric: 'detector-quality',
    cohort: '独立标签 / 正常样本与逆向层依赖',
    from,
    to,
    source: { kind: 'experiment', ref },
    completeness: 'partial',
    samples,
  }
}

function ruleBatch(commit: string, detector: ObservationBatch): ObservationBatch {
  const matches = detector.samples.every(
    ({ values }) => values['predictedPositive'] === values['actualPositive'],
  )
  return {
    metric: 'rule-evidence',
    cohort: '隔离 / 依赖方向的已知正反样本',
    commit,
    from: detector.from,
    to: detector.to,
    source: { kind: 'contract', ref: detector.source.ref },
    completeness: 'partial',
    samples: [
      {
        id: 'dependency-direction',
        at: detector.to,
        values: { covered: Number(matches), rules: 1 },
      },
    ],
  }
}

const root = mkdtempSync(join(tmpdir(), 'forgeloop-observation-matrix-'))
try {
  const policy = arrange(root)
  candidate(root, false)
  const checker = assess(root, policy).checker
  const hash = createHash('sha256')
    .update(readFileSync(import.meta.filename))
    .digest('hex')
  const ref =
    'architecture-observation-matrix / ' +
    hash +
    ' / checker ' +
    checker +
    ' / ' +
    new Date().toISOString()
  const detector = detectorBatch(root, policy, ref)
  const observations = [
    ...labBatches(root, policy, ref),
    ...(detector === undefined ? [] : [detector]),
  ]
  if (commit !== undefined && detector !== undefined) observations.push(ruleBatch(commit, detector))
  console.log(JSON.stringify({ schemaVersion: 1, observations }))
} finally {
  rmSync(root, { recursive: true, force: true })
}
