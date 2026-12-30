import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  readJobs,
  readOriginRepo,
  readRemoteBranchSha,
  readRun,
  readRuns,
  selectWorkflowRun,
  type WorkflowRun,
} from './ci-gate.ts'
import { errorOf, requireValue } from './support/runtime.ts'

interface Target {
  readonly repo: string
  readonly branch: string
  readonly sha: string
  readonly workflow: string
}

export function dispatchTarget(workflow: string, args: readonly string[]) {
  const [flag, value] = args
  const branch =
    flag === '--ref' && args.length === 2
      ? value
      : args.length === 1 && flag?.startsWith('--ref=') === true
        ? flag.slice(6)
        : undefined
  if (
    branch === undefined ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u.test(branch) ||
    branch.startsWith('refs/') ||
    branch.includes('..') ||
    branch.includes('//')
  )
    throw new Error('仅接受 --ref <远端分支>，带参数的场景须显式选择对应工作流')
  return {
    branch,
    event: workflow === 'quality.yml' && branch === 'main' ? 'push' : 'workflow_dispatch',
  }
}

function reserve(dir: string, key: string, submit: () => string): string {
  const db = new DatabaseSync(join(dir, 'forgeloop-dispatch.sqlite'))
  try {
    db.exec(
      'PRAGMA busy_timeout = 10000; CREATE TABLE IF NOT EXISTS dispatch (identity TEXT PRIMARY KEY, receipt TEXT)',
    )
    const claim = db.prepare('INSERT OR IGNORE INTO dispatch(identity) VALUES (?)').run(key)
    if (claim.changes === 0) {
      const receipt = db.prepare('SELECT receipt FROM dispatch WHERE identity=?').get(key)?.[
        'receipt'
      ]
      if (typeof receipt === 'string' && receipt !== '') return receipt
      throw new Error('派发结果待核对，禁止自动重放。请核实 GitHub 的运行记录')
    }
    const receipt = submit()
    db.prepare('UPDATE dispatch SET receipt=? WHERE identity=?').run(receipt, key)
    return receipt
  } finally {
    db.close()
  }
}

function describeRun(repo: string, run: WorkflowRun): string {
  return `https://github.com/${repo}/actions/runs/${run.id} attempt ${run.runAttempt} ${run.conclusion ?? run.status}`
}

export function dispatchOnce(
  dir: string,
  target: Target,
  runs: readonly WorkflowRun[],
  submit: () => string,
): string {
  const event =
    target.branch === 'main' && target.workflow === 'quality.yml' ? 'push' : 'workflow_dispatch'
  const found = selectWorkflowRun(runs, { ...target, event })
  if (found) return describeRun(target.repo, found)
  if (event === 'push') throw new Error('main 应等待对应的 push 运行，不能代用手动派发')
  return reserve(
    dir,
    JSON.stringify([target.repo, target.workflow, event, target.branch, target.sha]),
    submit,
  )
}

export function permitRetry(
  run: WorkflowRun,
  head: string,
  jobs: readonly { name: string; conclusion: string | null }[],
): boolean {
  if (
    run.path !== '.github/workflows/quality.yml' ||
    run.headSha !== head ||
    run.status !== 'completed' ||
    run.conclusion !== 'failure' ||
    run.runAttempt >= 4
  )
    return false
  const errors = jobs.filter(
    (j) => j.conclusion !== 'success' && j.conclusion !== 'skipped' && j.name !== 'quality',
  )
  return (
    errors.length > 0 &&
    errors.every(
      (j) =>
        (j.name === 'native / Native tests (macos-15)' && j.conclusion === 'cancelled') ||
        (j.name === 'mutation' && j.conclusion === 'timed_out'),
    )
  )
}

function commonDir(): string {
  return execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    encoding: 'utf8',
  }).trim()
}

export function retryInfrastructure(repo: string, run: WorkflowRun): boolean {
  const jobs = readJobs(repo, run.id, run.runAttempt)
  if (!permitRetry(run, readRemoteBranchSha(repo, run.headBranch), jobs)) return false
  const latest = selectWorkflowRun(readRuns(repo, run.headSha, run.headBranch, run.event), {
    branch: run.headBranch,
    sha: run.headSha,
    event: run.event,
    workflow: run.path,
  })
  if (latest?.id !== run.id || latest.runAttempt !== run.runAttempt) return false
  const message = reserve(commonDir(), JSON.stringify([repo, run.id, run.runAttempt]), () => {
    execFileSync('gh', ['run', 'rerun', '--failed', String(run.id), '--repo', repo], {
      stdio: 'inherit',
    })
    return '已请求重试 ' + String(run.id) + ' attempt ' + String(run.runAttempt)
  })
  console.log(message)
  return true
}

function main(workflow: string, args: string[]): void {
  const repo = requireValue(readOriginRepo(), 'GitHub origin')
  if (workflow === 'admit') {
    const id = Number(process.env['GITHUB_RUN_ID'])
    const run = readRun(repo, id)
    const runs = readRuns(repo, run.headSha, run.headBranch, run.event)
    if (
      run.headSha !== process.env['GITHUB_SHA'] ||
      run.headBranch !== process.env['GITHUB_REF_NAME'] ||
      !runs.some((r) => r.id === id)
    )
      throw new Error('当前运行身份不匹配')
    const prior = runs.find(
      (r) =>
        r.path === run.path &&
        r.id < id &&
        r.headBranch === run.headBranch &&
        r.headSha === run.headSha &&
        r.event === run.event,
    )
    if (prior) throw new Error('同一版本已有运行，请核对或重试原运行 ' + String(prior.id))
    return
  }
  if (!['quality.yml', 'release.yml', 'local-full.yml'].includes(workflow))
    throw new Error('不支持的工作流')
  const { branch, event } = dispatchTarget(workflow, args)
  const sha = readRemoteBranchSha(repo, branch)
  const runs = readRuns(repo, sha, branch, event)
  const receipt = dispatchOnce(commonDir(), { repo, branch, sha, workflow }, runs, () => {
    if (readRemoteBranchSha(repo, branch) !== sha) throw new Error('分支在派发前已更新')
    const message = execFileSync(
      'gh',
      ['workflow', 'run', workflow, '--repo', repo, '--ref', branch],
      { encoding: 'utf8' },
    ).trim()
    if (readRemoteBranchSha(repo, branch) !== sha)
      throw new Error('分支在派发后已更新，请核对实际运行')
    return message || '派发请求已发送，等待 GitHub 返回运行记录'
  })
  console.log(receipt)
}
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2] ?? '', process.argv.slice(3))
  } catch (error) {
    console.error(errorOf(error).message)
    process.exitCode = 1
  }
}
