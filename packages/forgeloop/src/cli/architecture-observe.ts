import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { asRecord } from '../domain/json.js'
import { observationBatchOf } from '../domain/architecture-observations.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import { ArchitectureObservationStore } from '../records/architecture-observations.js'
import { Database } from '../records/db.js'

const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024
const MAX_BATCHES = 512

function arg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag)
  if (index === -1) return undefined
  const value = process.argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--'))
    throw new Error('需要指定 ' + flag)
  return value
}

function readArtifact(path: string): unknown {
  if (path !== '-' && statSync(path).size > MAX_ARTIFACT_BYTES) throw new Error('证据文件过大')
  const bytes = readFileSync(path === '-' ? 0 : path)
  if (bytes.length > MAX_ARTIFACT_BYTES) throw new Error('证据文件过大')
  return JSON.parse(bytes.toString('utf8'))
}

function observationsOf(raw: unknown): readonly unknown[] {
  const manifest = asRecord(raw)
  const batches = manifest?.['observations']
  if (
    manifest?.['schemaVersion'] !== 1 ||
    !Array.isArray(batches) ||
    batches.length === 0 ||
    batches.length > MAX_BATCHES
  ) {
    throw new Error('证据须包含 1–512 个观察批次，schemaVersion 为 1')
  }
  return batches
}

function commitTime(repo: string, commit: string): number {
  const output = execFileSync(
    'git',
    ['--no-replace-objects', 'show', '-s', '--format=%H%x09%cI', commit, '--'],
    {
      cwd: repo,
      encoding: 'utf8',
      timeout: 5000,
      maxBuffer: 4096,
    },
  )
  const [found, stamp] = output.trim().split('\t')
  if (found !== commit || stamp === undefined) throw new Error('安装回执的版本不属于指定仓库')
  return Date.parse(stamp)
}

function localWebReceipt(file: string, repo: string) {
  const raw = asRecord(readArtifact(file))
  if (!raw) throw new Error('安装回执必须是对象')
  const commit = raw['commit']
  const artifact = raw['artifact']
  const hash = raw['artifactSha256']
  const started = raw['runtimeStartedAt']
  if (
    !architectureCommitSha(commit) ||
    typeof artifact !== 'string' ||
    typeof hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(hash) ||
    typeof started !== 'string' ||
    raw['profile'] !== 'web' ||
    raw['status'] !== 'runtime_verified' ||
    raw['httpStatus'] !== 200
  ) {
    throw new Error('需要已验证为 HTTP 200 的本机 Web 宿主安装回执')
  }
  if (
    statSync(artifact).size > MAX_ARTIFACT_BYTES ||
    createHash('sha256').update(readFileSync(artifact)).digest('hex') !== hash
  ) {
    throw new Error('安装包 SHA-256 与回执不匹配')
  }
  const date = Date.parse(started)
  const committed = commitTime(repo, commit)
  if (!Number.isFinite(date) || !Number.isFinite(committed) || date < committed) {
    throw new Error('安装回执的时间与提交不匹配')
  }
  const at = new Date(date).toISOString()
  return {
    metric: 'dora-outcomes',
    cohort: '本机 DSH Web / 已核验安装',
    commit,
    from: at,
    to: at,
    source: { kind: 'workflow', ref: resolve(file) },
    completeness: 'partial',
    samples: [{ id: hash + ':' + at, at, values: { deployed: 1, leadMs: date - committed } }],
  }
}

function ciJobs(file: string, repo: string) {
  const run = asRecord(readArtifact(file))
  if (!run || run['status'] !== 'completed' || run['conclusion'] !== 'success') {
    throw new Error('需要已成功完成的 CI 运行')
  }
  const head = run['headSha']
  const id = run['databaseId']
  const jobs = run['jobs']
  if (
    !architectureCommitSha(head) ||
    typeof id !== 'number' ||
    !Number.isSafeInteger(id) ||
    !Array.isArray(jobs)
  ) {
    throw new Error('CI 缺少提交、运行号或作业记录')
  }
  commitTime(repo, head)
  const full = jobs
    .map(asRecord)
    .find((job) => job?.['name'] === 'full' && job['conclusion'] === 'success')
  const end = full?.['completedAt']
  const start = full?.['startedAt']
  const url = run['url']
  if (typeof end !== 'string' || typeof start !== 'string' || typeof url !== 'string') {
    throw new Error('CI 缺少通过的 full 作业及其起止时间')
  }
  const elapsedMs = Date.parse(end) - Date.parse(start)
  return {
    metric: 'build-impact',
    cohort: 'GitHub Actions / full 作业总耗时',
    commit: head,
    from: start,
    to: end,
    source: { kind: 'ci', ref: url + '#full' },
    completeness: 'partial',
    samples: [{ id: String(id) + '/full', at: end, values: { elapsedMs } }],
  }
}

function run(): void {
  const path = arg('--db')
  const project = arg('--project')
  const sources = [
    { flag: '--artifact', collect: (file: string) => observationsOf(readArtifact(file)) },
    {
      flag: '--local-web-receipt',
      collect: (file: string) => [localWebReceipt(file, resolve(arg('--git') ?? process.cwd()))],
    },
    {
      flag: '--ci-jobs',
      collect: (file: string) => [ciJobs(file, resolve(arg('--git') ?? process.cwd()))],
    },
  ].flatMap(({ flag, collect }) => {
    const file = arg(flag)
    return file === undefined ? [] : [{ file, collect }]
  })
  const input = sources[0]
  if (path === undefined || project === undefined || sources.length !== 1 || input === undefined) {
    throw new Error(
      '用法：architecture-observe.js --db <records.sqlite> --project <项目> (--artifact <文件或 -> | --local-web-receipt <回执> | --ci-jobs <运行记录>) [--git <仓库>]',
    )
  }
  const data = input.collect(input.file)
  const batches = data.map(observationBatchOf)
  const db = Database.open(resolve(path))
  try {
    const store = new ArchitectureObservationStore(db.handle)
    const digests = db.transaction(() => batches.map((batch) => store.record(project, batch)))
    console.log(JSON.stringify({ project, batches: batches.length, digests }))
  } finally {
    db.close()
  }
}

try {
  run()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 2
}
